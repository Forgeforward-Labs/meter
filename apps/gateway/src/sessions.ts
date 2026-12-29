import { randomUUID } from 'node:crypto'
import { MeterError, verifyCommitment, type DayUsage, type DeveloperOverview, type DeveloperSession, type ModelUsage, type Price, type SessionView } from '@meter/protocol'
import type { ChannelAdapter } from './channel/types'
import type { Logger } from './logger'
import type { SessionRow, Store } from './store'

/** In-memory view of one open session. The store is the source of truth across restarts. */
export interface GatewayStats {
  sessions: number
  closedSessions: number
  tokens: number
  commitments: number
  /** base units consumed across all sessions in the pricing asset */
  consumed: string
  /** on-chain transactions: deploys plus closes */
  transactions: number
  latest: {
    /** the token this session's channel holds, and its credit window in that asset */
    token: string
    window: string
    tokens: number
    consumed: string
    signed: string
    deposit: string
    status: string
    streaming: boolean
    transactions: number
    lastActivityAt: number
  } | null
}

export class SessionRuntime {
  U: bigint
  S: bigint
  readonly D: bigint
  lastSignature: string | null
  status: SessionRow['status']
  activeStreams = 0
  /** tokens of streams in flight, not yet in the requests table */
  streamingTokens = 0
  lastActivity: number
  private waiters = new Set<() => void>()
  private chain: Promise<unknown> = Promise.resolve()

  constructor(readonly row: SessionRow, readonly prices: Map<string, Price>, readonly W: bigint) {
    this.U = BigInt(row.consumed)
    this.S = BigInt(row.signed)
    this.D = BigInt(row.deposit)
    this.lastSignature = row.last_signature
    this.status = row.status
    this.lastActivity = row.last_activity_at
  }

  get id(): string {
    return this.row.id
  }

  /** Serialize commitment and close handling per session. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn)
    this.chain = next.catch(() => undefined)
    return next
  }

  /** Resolves true when S rises (or the session state changes), false after `ms`. */
  waitForPayment(ms: number, signal?: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (v: boolean) => {
        clearTimeout(t)
        this.waiters.delete(wake)
        signal?.removeEventListener('abort', onAbort)
        resolve(v)
      }
      const wake = () => done(true)
      const onAbort = () => done(false)
      const t = setTimeout(() => done(false), ms)
      this.waiters.add(wake)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  notify(): void {
    for (const w of [...this.waiters]) w()
  }
}

/** What a new channel holding `token` is priced at, or why it is refused. */
export interface AssetTerms {
  code: string
  prices: Record<string, { in1k: string; out1k: string }>
  window: bigint
  minDeposit: bigint
}

export interface SessionManagerDeps {
  store: Store
  channels: ChannelAdapter
  log: Logger
  payee: string
  /** terms for a channel in `token`: prices, window and minimum deposit in that asset; throws to refuse it */
  terms: (token: string) => AssetTerms
  /** credit window for sessions stored before per-asset windows */
  defaultWindow: bigint
  /** reject channels whose refund waiting period is shorter (ledgers) */
  minRefundWait?: number
  now?: () => number
}

export class SessionManager {
  private live = new Map<string, SessionRuntime>()
  private readonly now: () => number

  constructor(private readonly d: SessionManagerDeps) {
    this.now = d.now ?? Date.now
  }

  /** Register a channel the client deployed, after checking it on-chain (GW-3). */
  /**
   * Register a deployed channel. `zeroSignature`, a signature over the commitment for 0, is
   * checked and stored like any commitment, so a session that spends nothing still closes
   * on-chain with a full refund instead of leaving the deposit in the contract.
   */
  async open(channel: string, commitmentKey: string, zeroSignature?: string): Promise<SessionRuntime> {
    const existing = this.d.store.getSessionByChannel(channel)
    if (existing) {
      if (existing.status !== 'open') throw new MeterError('session_closing', 'channel already settled')
      return this.get(existing.id)
    }
    let info
    try {
      info = await this.d.channels.read(channel)
    } catch (e) {
      throw new MeterError('channel_mismatch', `cannot read channel: ${(e as Error).message}`)
    }
    if (info.recipient !== this.d.payee) throw new MeterError('channel_mismatch', 'channel recipient is not this gateway')
    const terms = this.d.terms(info.token) // throws for a token the gateway does not accept, or one with no fresh rate
    if (info.commitmentKey !== null && info.commitmentKey !== commitmentKey) throw new MeterError('channel_mismatch', 'commitment key differs from the channel')
    if (info.refundWaitingPeriod !== null && info.refundWaitingPeriod < (this.d.minRefundWait ?? 0)) {
      throw new MeterError('channel_mismatch', `refund waiting period ${info.refundWaitingPeriod} < ${this.d.minRefundWait} ledgers`)
    }
    if (info.closing) throw new MeterError('channel_mismatch', 'channel is closing')
    if (info.balance < terms.minDeposit) throw new MeterError('deposit_too_low', `deposit ${info.balance} < minDeposit ${terms.minDeposit} (${terms.code})`)
    if (zeroSignature !== undefined) {
      let bytes: Uint8Array
      try {
        bytes = await this.d.channels.commitmentBytes(channel, 0n)
      } catch (e) {
        throw new MeterError('commitment_invalid', `simulation failed: ${(e as Error).message}`)
      }
      if (!verifyCommitment(commitmentKey, bytes, zeroSignature)) throw new MeterError('commitment_invalid', 'bad signature on the zero commitment')
    }

    const t = this.now()
    const row: SessionRow = {
      id: `ses_${randomUUID().replace(/-/g, '')}`,
      channel,
      funder: info.funder,
      commitment_pubkey: commitmentKey,
      token: info.token,
      deposit: info.balance.toString(),
      consumed: '0',
      signed: '0',
      last_signature: zeroSignature?.toLowerCase() ?? null,
      status: 'open',
      prices: JSON.stringify(terms.prices),
      credit_window: terms.window.toString(),
      created_at: t,
      last_activity_at: t,
      close_tx: null,
      paid: null,
      refunded: null,
    }
    this.d.store.insertSession(row)
    this.d.log.info({ session: row.id, channel, deposit: row.deposit, asset: terms.code }, 'session opened')
    return this.get(row.id)
  }

  /** The in-memory runtime of a session, if it is loaded; never loads one. */
  peek(id: string): SessionRuntime | undefined {
    return this.live.get(id)
  }

  get(id: string): SessionRuntime {
    const hit = this.live.get(id)
    if (hit) return hit
    const row = this.d.store.getSession(id)
    if (!row) throw new MeterError('session_not_found', 'unknown session')
    const parsed = JSON.parse(row.prices) as Record<string, { in1k: string; out1k: string }>
    const prices = new Map(Object.entries(parsed).map(([k, v]) => [k, { in1k: BigInt(v.in1k), out1k: BigInt(v.out1k) }]))
    const rt = new SessionRuntime(row, prices, row.credit_window ? BigInt(row.credit_window) : this.d.defaultWindow)
    this.live.set(id, rt)
    return rt
  }

  /** Totals across every session, plus the most recent one (live while it streams). No keys, addresses or signatures. */
  stats(pricingToken?: string): GatewayStats {
    const t = this.d.store.totals(pricingToken)
    const live = [...this.live.values()]
    const latestRow = this.d.store.latestSession()
    const rt = latestRow ? this.live.get(latestRow.id) : undefined
    const latest = latestRow && {
      token: latestRow.token,
      window: latestRow.credit_window ?? this.d.defaultWindow.toString(),
      tokens: this.d.store.sessionTokens(latestRow.id) + (rt?.streamingTokens ?? 0),
      consumed: (rt?.U ?? BigInt(latestRow.consumed)).toString(),
      signed: (rt?.S ?? BigInt(latestRow.signed)).toString(),
      deposit: latestRow.deposit,
      status: rt?.status ?? latestRow.status,
      streaming: (rt?.activeStreams ?? 0) > 0,
      transactions: latestRow.status === 'closed' ? 2 : 1,
      lastActivityAt: rt?.lastActivity ?? latestRow.last_activity_at,
    }
    return {
      sessions: t.sessions,
      closedSessions: t.closed,
      tokens: t.tokens + live.reduce((n, r) => n + r.streamingTokens, 0),
      commitments: t.commitments,
      consumed: t.consumed.toString(),
      // one deploy per session, one close per settled session
      transactions: t.sessions + t.closed,
      latest: latest ?? null,
    }
  }

  /**
   * What one funding account has spent here: its sessions (live figures for open ones),
   * and usage by model and by day. Signatures and commitment keys are left out.
   */
  developer(account: string, token?: string): Omit<DeveloperOverview, 'network' | 'channelMode'> {
    // money in different assets is never added together: one asset's sessions at a time
    const rows = this.d.store.sessionsByFunder(account).filter((r) => !token || r.token === token)
    const reqs = this.d.store.requestsForSessions(rows.map((r) => r.id))
    const perSession = new Map<string, { requests: number; prompt: number; completion: number; models: Set<string> }>()
    const byModel = new Map<string, { requests: number; prompt: number; completion: number; cost: bigint }>()
    const byDay = new Map<string, { requests: number; tokens: number; cost: bigint }>()
    for (const r of reqs) {
      const s = perSession.get(r.session_id) ?? { requests: 0, prompt: 0, completion: 0, models: new Set<string>() }
      s.requests++
      s.prompt += r.prompt_tokens
      s.completion += r.completion_tokens
      s.models.add(r.model)
      perSession.set(r.session_id, s)
      const m = byModel.get(r.model) ?? { requests: 0, prompt: 0, completion: 0, cost: 0n }
      m.requests++
      m.prompt += r.prompt_tokens
      m.completion += r.completion_tokens
      m.cost += BigInt(r.cost)
      byModel.set(r.model, m)
      const day = new Date(r.ended_at).toISOString().slice(0, 10)
      const dd = byDay.get(day) ?? { requests: 0, tokens: 0, cost: 0n }
      dd.requests++
      dd.tokens += r.prompt_tokens + r.completion_tokens
      dd.cost += BigInt(r.cost)
      byDay.set(day, dd)
    }

    let spent = 0n, settled = 0n, refunded = 0n, openRemaining = 0n
    const sessions: DeveloperSession[] = rows.map((row) => {
      const rt = this.live.get(row.id)
      const U = rt?.U ?? BigInt(row.consumed)
      const D = BigInt(row.deposit)
      const status = rt?.status ?? row.status
      const u = perSession.get(row.id)
      spent += U
      if (row.paid) settled += BigInt(row.paid)
      if (row.refunded) refunded += BigInt(row.refunded)
      if (status !== 'closed') openRemaining += D - U
      return {
        sessionId: row.id,
        channel: row.channel,
        status,
        deposit: row.deposit,
        consumed: U.toString(),
        signed: (rt?.S ?? BigInt(row.signed)).toString(),
        paid: row.paid,
        refunded: row.refunded,
        closeTx: row.close_tx,
        createdAt: row.created_at,
        lastActivityAt: rt?.lastActivity ?? row.last_activity_at,
        requests: u?.requests ?? 0,
        promptTokens: u?.prompt ?? 0,
        completionTokens: u?.completion ?? 0,
        models: [...(u?.models ?? [])],
        streaming: (rt?.activeStreams ?? 0) > 0,
      }
    })
    const models: ModelUsage[] = [...byModel].map(([model, m]) => ({ model, requests: m.requests, promptTokens: m.prompt, completionTokens: m.completion, cost: m.cost.toString() }))
    models.sort((a, b) => (BigInt(b.cost) > BigInt(a.cost) ? 1 : BigInt(b.cost) < BigInt(a.cost) ? -1 : 0))
    const days: DayUsage[] = [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, x]) => ({ day, requests: x.requests, tokens: x.tokens, cost: x.cost.toString() }))
    return {
      account,
      totals: {
        sessions: sessions.length,
        openSessions: sessions.filter((s) => s.status !== 'closed').length,
        requests: reqs.length,
        promptTokens: reqs.reduce((n, r) => n + r.prompt_tokens, 0),
        completionTokens: reqs.reduce((n, r) => n + r.completion_tokens, 0),
        spent: spent.toString(),
        settled: settled.toString(),
        refunded: refunded.toString(),
        openRemaining: openRemaining.toString(),
      },
      sessions,
      byModel: models,
      byDay: days,
    }
  }

  view(rt: SessionRuntime): SessionView {
    const row = this.d.store.getSession(rt.id)!
    return {
      sessionId: rt.id,
      channel: row.channel,
      funder: row.funder,
      deposit: rt.D.toString(),
      consumed: rt.U.toString(),
      signed: rt.S.toString(),
      status: rt.status,
      requests: this.d.store.countRequests(rt.id),
      closeTx: row.close_tx,
      paid: row.paid,
      refunded: row.refunded,
    }
  }

  touch(rt: SessionRuntime): void {
    rt.lastActivity = this.now()
  }

  persistConsumed(rt: SessionRuntime): void {
    this.d.store.updateConsumed(rt.id, rt.U, this.now())
  }

  /** Verify and persist a cumulative commitment, then raise S (GW-6, GW-8). */
  commit(rt: SessionRuntime, amount: bigint, signatureHex: string): Promise<{ signed: bigint; consumed: bigint }> {
    return rt.exclusive(async () => {
      if (rt.status !== 'open') throw new MeterError('session_closing', 'session is closing')
      if (amount <= rt.S) throw new MeterError('commitment_not_increasing', `amount ${amount} is not above signed ${rt.S}`)
      if (amount > rt.D) throw new MeterError('commitment_exceeds_deposit', `amount ${amount} exceeds deposit ${rt.D}`)
      let bytes: Uint8Array
      try {
        bytes = await this.d.channels.commitmentBytes(rt.row.channel, amount)
      } catch (e) {
        throw new MeterError('commitment_invalid', `simulation failed: ${(e as Error).message}`)
      }
      if (!verifyCommitment(rt.row.commitment_pubkey, bytes, signatureHex)) {
        throw new MeterError('commitment_invalid', 'bad signature')
      }
      const t = this.now()
      this.d.store.saveCommitment(rt.id, amount, signatureHex.toLowerCase(), t)
      rt.S = amount
      rt.lastSignature = signatureHex.toLowerCase()
      rt.lastActivity = t
      rt.notify()
      this.d.log.debug({ session: rt.id, signed: amount.toString(), consumed: rt.U.toString() }, 'commitment accepted')
      return { signed: rt.S, consumed: rt.U }
    })
  }

  /** Settle on-chain with the highest commitment (GW-9). */
  close(rt: SessionRuntime): Promise<{ txHash: string | null; paid: bigint; refunded: bigint }> {
    return rt.exclusive(async () => {
      if (rt.status === 'closed') {
        const row = this.d.store.getSession(rt.id)!
        return { txHash: row.close_tx, paid: BigInt(row.paid ?? '0'), refunded: BigInt(row.refunded ?? '0') }
      }
      rt.status = 'closing'
      this.d.store.setStatus(rt.id, 'closing')
      rt.notify() // release paused streams so they end
      const unpaid = rt.U - rt.S
      if (unpaid > 0n) this.d.log.warn({ session: rt.id, unpaid: unpaid.toString() }, 'closing with unpaid consumption (bounded by W)')
      let txHash: string | null = null
      // lastSignature covers S, or 0 when only the zero commitment was given at open.
      if (rt.lastSignature) {
        try {
          txHash = await this.d.channels.close(rt.row.channel, rt.S, rt.lastSignature)
        } catch (e) {
          rt.status = 'open'
          this.d.store.setStatus(rt.id, 'open')
          this.d.log.error({ session: rt.id, err: (e as Error).message }, 'close failed')
          throw new MeterError('settlement_failed', `close failed: ${(e as Error).message}`)
        }
      }
      // Without any signature (an older client that spent nothing) no close is submitted; the
      // funder recovers the deposit through the contract's refund path.
      const paid = rt.S
      const refunded = rt.D - rt.S
      rt.status = 'closed'
      this.d.store.markClosed(rt.id, txHash, paid, refunded)
      this.d.log.info({ session: rt.id, txHash, paid: paid.toString(), refunded: refunded.toString() }, 'session closed')
      return { txHash, paid, refunded }
    })
  }

  /** Close sessions idle for longer than `idleMs` with no stream in flight. */
  async closeIdle(idleMs: number): Promise<number> {
    let n = 0
    for (const row of this.d.store.listOpenSessions()) {
      const rt = this.get(row.id)
      if (rt.status !== 'open' || rt.activeStreams > 0) continue
      if (this.now() - rt.lastActivity < idleMs) continue
      try {
        await this.close(rt)
        n++
      } catch {
        /* logged in close(); retried next sweep */
      }
    }
    return n
  }
}
