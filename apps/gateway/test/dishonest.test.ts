import { describe, expect, it } from 'vitest'
import OpenAI from 'openai'
import { allowedSlack, costOf, withinTolerance, type OperatorOverview } from '@meter/protocol'
import { OverReportError, type Settled } from '@meter/sdk'
import { claimedTokens } from '../src/meter'
import { GW, MODEL, makeClient, makeGateway } from './harness'

const D = 10_000_000n
const TOKEN = 'operator-token-for-tests-0123456789'
const OUT1K = 20_000n // DEFAULT_MODELS[0] completion price
const LONG = 'Explain payment channels on Stellar in detail, step by step, with an example.'

type Gw = ReturnType<typeof makeGateway>

/** A session on `gw` that collects errors and resolves `settled` when the channel closes. */
function session(gw: Gw) {
  const errors: Error[] = []
  let settle!: (s: Settled) => void
  const settled = new Promise<Settled>((r) => (settle = r))
  const client = makeClient(gw, { onError: (e) => errors.push(e), onSettled: (s) => settle(s) })
  const ai = new OpenAI({ baseURL: client.baseURL, apiKey: 'unused', fetch: client.fetch, maxRetries: 0 })
  const ask = async () => {
    const stream = await ai.chat.completions.create({ model: MODEL, stream: true, messages: [{ role: 'user', content: LONG }] })
    let text = ''
    for await (const c of stream) text += c.choices[0]?.delta?.content ?? ''
    return text
  }
  return { client, errors, settled, ask }
}

describe('dishonest gateway demo', () => {
  it('inflates the claimed count by the percentage, rounding up', () => {
    expect(claimedTokens(100, 0)).toBe(100)
    expect(claimedTokens(100, 10)).toBe(110)
    expect(claimedTokens(33, 10)).toBe(37)
  })

  it('an over-report inside tolerance is signed: the client pays the small excess and keeps going', async () => {
    // +2% never exceeds the 2%-or-8-tokens slack
    const gw = makeGateway({ WINDOW_TOKENS: '512', METER_INTERVAL: '32', DISHONEST_OVERREPORT_PCT: '2' })
    const s = session(gw)
    const l = await s.client.openSession({ deposit: D })
    await s.ask()
    await s.ask()
    expect(s.errors.filter((e) => e instanceof OverReportError)).toHaveLength(0)
    const r = await s.client.closeSession()
    expect(r.paid).toBe(l.S)
    expect(r.paid).toBeGreaterThan(l.U) // the excess was within tolerance, so it was paid
    expect(r.paid - l.U).toBeLessThanOrEqual(costOf(allowedSlack(l.completionTokens), OUT1K) * 2n)
  })

  it('an over-report outside tolerance is refused: no signature for it, channel closed with the last honest commitment', async () => {
    const gw = makeGateway({ WINDOW_TOKENS: '512', METER_INTERVAL: '32', DISHONEST_OVERREPORT_PCT: '25' })
    const s = session(gw)
    const l = await s.client.openSession({ deposit: D })
    await expect(s.ask()).rejects.toThrow()
    const err = s.errors.find((e): e is OverReportError => e instanceof OverReportError)
    expect(err).toBeDefined()
    expect(withinTolerance(err!.claimed.tokens, err!.counted.tokens)).toBe(false)

    const r = await s.settled
    const row = gw.store.getSession(l.sessionId)!
    expect(row.status).toBe('closed')
    // early meter events were within tolerance and signed; the refused one was not
    expect(l.S).toBeGreaterThan(0n)
    // settled exactly the last commitment the client signed, never the inflated figure it refused
    expect(r.paid).toBe(l.S)
    expect(BigInt(row.paid!)).toBe(l.S)
    expect(r.paid).toBeLessThan(BigInt(gw.mgr.get(l.sessionId).U))
    // and that commitment was within tolerance of the client's own count at the time
    expect(r.paid).toBeLessThanOrEqual(l.U + costOf(allowedSlack(err!.counted.tokens), OUT1K))
    expect(r.refunded).toBe(D - l.S)
    expect(gw.channels.get(l.channel)!.payouts).toEqual({ recipient: l.S, funder: D - l.S })
  })

  it('the operator switches it on and off live; it is refused on pubnet', async () => {
    const gw = makeGateway({ ADMIN_TOKEN: TOKEN, WINDOW_TOKENS: '512', METER_INTERVAL: '32' })
    const admin = (path: string, init: RequestInit = {}) =>
      gw.fetch(`${GW}/v1/admin${path}`, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` } })
    const pct = async () => ((await (await admin('/overview')).json()) as OperatorOverview).overreportPct
    expect(await pct()).toBe(0)

    const honest = session(gw)
    await honest.client.openSession({ deposit: D })
    await honest.ask()
    expect(honest.errors).toHaveLength(0)

    expect((await admin('/dishonest', { method: 'POST', body: JSON.stringify({ pct: 25 }) })).status).toBe(200)
    expect(await pct()).toBe(25)
    await expect(honest.ask()).rejects.toThrow() // the same open session is now over-charged and refuses
    expect(honest.errors.some((e) => e instanceof OverReportError)).toBe(true)

    await admin('/dishonest', { method: 'POST', body: JSON.stringify({ pct: 0 }) })
    expect(await pct()).toBe(0)
    expect((await admin('/dishonest', { method: 'POST', body: JSON.stringify({ pct: 101 }) })).status).toBe(400)

    expect(() => makeGateway({ NETWORK: 'stellar:pubnet', DISHONEST_OVERREPORT_PCT: '10' })).toThrow(/pubnet/)
    const pub = makeGateway({ NETWORK: 'stellar:pubnet', ADMIN_TOKEN: TOKEN })
    const r = await pub.fetch(`${GW}/v1/admin/dishonest`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ pct: 10 }) })
    expect(r.status).toBe(403)
  })
})
