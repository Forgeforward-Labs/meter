import { describe, expect, it } from 'vitest'
import { METER_SESSION_HEADER, MeterError } from '@meter/protocol'
import { RateLimiter, StreamSlots } from '../src/limits'
import { MockBackend } from '../src/backends/mock'
import { GW, MODEL, makeClient, makeGateway } from './harness'

type Gw = ReturnType<typeof makeGateway>

/** A big window, so unsigned raw requests never hit a payment pause (which would add a retry). */
const LIMITS = { WINDOW_TOKENS: '100000', CHAT_PER_MIN: '1000', CHAT_SESSION_PER_MIN: '1000' }

async function openSession(gw: Gw): Promise<string> {
  const l = await makeClient(gw).openSession({ deposit: 10_000_000n })
  return l.sessionId
}

function chat(gw: Gw, sessionId: string, opts: { stream?: boolean; headers?: Record<string, string> } = {}) {
  return gw.fetch(`${GW}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', [METER_SESSION_HEADER]: sessionId, ...opts.headers },
    body: JSON.stringify({ model: MODEL, stream: opts.stream ?? false, messages: [{ role: 'user', content: 'hi' }] }),
  })
}

describe('RateLimiter', () => {
  it('allows perMin hits a minute per key, then says how long to wait', () => {
    let now = 0
    const rl = new RateLimiter(2, () => now)
    expect([rl.take('a'), rl.take('a')]).toEqual([0, 0])
    now = 15_000
    expect(rl.take('a')).toBe(45)
    expect(rl.take('b')).toBe(0)
    now = 60_000
    expect(rl.take('a')).toBe(0)
    expect(() => {
      rl.check('a', 'slow down')
      rl.check('a', 'slow down')
    }).toThrow(MeterError)
  })
})

describe('StreamSlots', () => {
  it('caps requests in flight per session and in total; release is idempotent', () => {
    const slots = new StreamSlots(1, 2)
    const a = slots.acquire('s1')
    expect(() => slots.acquire('s1')).toThrow(/per session/)
    const b = slots.acquire('s2')
    expect(() => slots.acquire('s3')).toThrow(/busy/)
    a()
    a()
    expect(slots.active).toBe(1)
    slots.acquire('s1')
    b()
    expect(slots.active).toBe(1)
  })
})

describe('chat rate limits', () => {
  it('limits requests per session with a 429 and Retry-After; other sessions are unaffected', async () => {
    const gw = makeGateway({ ...LIMITS, CHAT_SESSION_PER_MIN: '2' })
    const s1 = await openSession(gw)
    expect((await chat(gw, s1)).status).toBe(200)
    expect((await chat(gw, s1)).status).toBe(200)
    const r = await chat(gw, s1)
    expect(r.status).toBe(429)
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0)
    expect((await r.json()).error.code).toBe('rate_limited')
    expect((await chat(gw, await openSession(gw))).status).toBe(200)
  })

  it('limits requests per client address across sessions', async () => {
    const gw = makeGateway({ ...LIMITS, CHAT_PER_MIN: '2' })
    const [s1, s2] = [await openSession(gw), await openSession(gw)]
    expect((await chat(gw, s1)).status).toBe(200)
    expect((await chat(gw, s2)).status).toBe(200)
    expect((await chat(gw, s1)).status).toBe(429)
  })

  it('ignores X-Forwarded-For unless TRUST_PROXY is set, then keys on the hop the proxy added', async () => {
    const spoof = (ip: string) => ({ headers: { 'x-forwarded-for': ip } })
    const direct = makeGateway({ ...LIMITS, CHAT_PER_MIN: '1' })
    const s = await openSession(direct)
    expect((await chat(direct, s, spoof('1.1.1.1'))).status).toBe(200)
    expect((await chat(direct, s, spoof('2.2.2.2'))).status).toBe(429)

    const proxied = makeGateway({ ...LIMITS, CHAT_PER_MIN: '1', TRUST_PROXY: 'true' })
    const p = await openSession(proxied)
    expect((await chat(proxied, p, spoof('9.9.9.9, 1.1.1.1'))).status).toBe(200)
    // a forged first entry does not help: the proxy's own entry is the same address
    expect((await chat(proxied, p, spoof('8.8.8.8, 1.1.1.1'))).status).toBe(429)
    expect((await chat(proxied, p, spoof('2.2.2.2'))).status).toBe(200)
  })

  it('caps concurrent requests per session and frees the slot when a stream ends or is cancelled', async () => {
    const gw = makeGateway({ ...LIMITS, CHAT_SESSION_CONCURRENCY: '1' }, { backend: new MockBackend(5) })
    const s = await openSession(gw)
    const first = await chat(gw, s, { stream: true })
    expect(first.status).toBe(200)
    const busy = await chat(gw, s, { stream: true })
    expect(busy.status).toBe(429)
    expect(busy.headers.get('retry-after')).toBe('1')
    await first.text() // stream to the end
    const second = await chat(gw, s, { stream: true })
    expect(second.status).toBe(200)
    await second.body!.cancel()
    expect((await chat(gw, s)).status).toBe(200)
  })

  it('caps requests in flight across the gateway', async () => {
    const gw = makeGateway({ ...LIMITS, CHAT_MAX_ACTIVE: '1' }, { backend: new MockBackend(5) })
    const [s1, s2] = [await openSession(gw), await openSession(gw)]
    const first = await chat(gw, s1, { stream: true })
    const r = await chat(gw, s2, { stream: true })
    expect(r.status).toBe(429)
    expect((await r.json()).error.message).toMatch(/busy/)
    await first.body!.cancel()
    expect((await chat(gw, s2)).status).toBe(200)
  })
})
