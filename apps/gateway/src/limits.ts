import { MeterError } from '@meter/protocol'

/**
 * Fixed-window limiter: at most `perMin` hits per key per minute. Old windows are
 * dropped as the map grows, so a flood of distinct keys cannot exhaust memory.
 */
export class RateLimiter {
  private hits = new Map<string, { n: number; at: number }>()

  constructor(
    private readonly perMin: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Seconds until `key` may try again; 0 when this hit is allowed (and counted). */
  take(key: string): number {
    const now = this.now()
    const h = this.hits.get(key)
    if (!h || now - h.at >= 60_000) {
      if (this.hits.size >= 10_000) this.prune(now)
      this.hits.set(key, { n: 1, at: now })
      return 0
    }
    h.n++
    return h.n <= this.perMin ? 0 : Math.max(1, Math.ceil((h.at + 60_000 - now) / 1000))
  }

  /** Throws `rate_limited` (429 with Retry-After) when `key` is over the limit. */
  check(key: string, message: string): void {
    const wait = this.take(key)
    if (wait > 0) throw new MeterError('rate_limited', message, { retryAfter: wait })
  }

  private prune(now: number): void {
    for (const [k, h] of this.hits) if (now - h.at >= 60_000) this.hits.delete(k)
  }
}

/**
 * Counts chat requests in flight, per session and across the gateway. `acquire` returns
 * a release function that is safe to call more than once.
 */
export class StreamSlots {
  private perSession = new Map<string, number>()
  private total = 0

  constructor(
    private readonly maxPerSession: number,
    private readonly maxTotal: number,
  ) {}

  get active(): number {
    return this.total
  }

  acquire(sessionId: string): () => void {
    const mine = this.perSession.get(sessionId) ?? 0
    if (mine >= this.maxPerSession) throw new MeterError('rate_limited', `at most ${this.maxPerSession} requests at once per session`, { retryAfter: 1 })
    if (this.total >= this.maxTotal) throw new MeterError('rate_limited', 'gateway is busy, try again shortly', { retryAfter: 1 })
    this.perSession.set(sessionId, mine + 1)
    this.total++
    let released = false
    return () => {
      if (released) return
      released = true
      this.total--
      const left = (this.perSession.get(sessionId) ?? 1) - 1
      if (left > 0) this.perSession.set(sessionId, left)
      else this.perSession.delete(sessionId)
    }
  }
}
