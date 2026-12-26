import { describe, expect, it } from 'vitest'
import OpenAI from 'openai'
import { Keypair } from '@stellar/stellar-sdk'
import type { Discovery, OperatorOverview } from '@meter/protocol'
import { devChannelOpener } from '@meter/sdk'
import { DEFAULT_MODELS, type ModelConfig } from '../src/config'
import { Store } from '../src/store'
import { GW, MODEL, makeClient, makeGateway } from './harness'

const D = 10_000_000n
const TOKEN = 'operator-token-for-tests-0123456789'
const MODELS: ModelConfig[] = [DEFAULT_MODELS[0]!, { id: 'meter-chat-2', priceIn1k: 1_000n, priceOut1k: 4_000n }]

type Gw = ReturnType<typeof makeGateway>
const admin = (gw: Gw, path: string, init: RequestInit = {}, token = TOKEN) =>
  gw.fetch(`${GW}/v1/admin${path}`, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...init.headers } })
const overview = async (gw: Gw) => (await (await admin(gw, '/overview')).json()) as OperatorOverview
const setModel = (gw: Gw, body: object) => admin(gw, '/models', { method: 'POST', body: JSON.stringify(body) })
const discovery = async (gw: Gw) => (await (await gw.fetch(`${GW}/.well-known/meter`)).json()) as Discovery

async function chat(client: ReturnType<typeof makeClient>, model = MODEL) {
  const ai = new OpenAI({ baseURL: client.baseURL, apiKey: 'unused', fetch: client.fetch, maxRetries: 0 })
  return ai.chat.completions.create({ model, messages: [{ role: 'user', content: 'what is a channel?' }] })
}

describe('operator dashboard', () => {
  it('is off without ADMIN_TOKEN, and needs the exact token when on', async () => {
    const off = makeGateway()
    expect((await admin(off, '/overview')).status).toBe(403)
    const gw = makeGateway({ ADMIN_TOKEN: TOKEN })
    expect((await admin(gw, '/overview', {}, 'wrong-token-wrong-token-wrong')).status).toBe(401)
    expect((await gw.fetch(`${GW}/v1/admin/overview`)).status).toBe(401)
    expect((await admin(gw, '/overview')).status).toBe(200)
    expect(() => makeGateway({ ADMIN_TOKEN: 'short' })).toThrow(/24 characters/)
  })

  it('reports money and usage across sessions, with no signatures', async () => {
    const gw = makeGateway({ ADMIN_TOKEN: TOKEN, WINDOW_TOKENS: '256', METER_INTERVAL: '32' }, { models: MODELS })
    const funder = Keypair.random().publicKey()
    const a = makeClient(gw, { opener: devChannelOpener(GW, gw.fetch, { funder }) })
    const la = await a.openSession({ deposit: D })
    await chat(a)
    await chat(a, 'meter-chat-2')
    const b = makeClient(gw)
    const lb = await b.openSession({ deposit: D })
    await chat(b)
    await b.closeSession()

    const o = await overview(gw)
    expect(o.payee).toBe(gw.payee)
    expect(o.totals).toMatchObject({ sessions: 2, openSessions: 1, funders: 2, requests: 3, transactions: 3 })
    expect(BigInt(o.totals.consumed)).toBe(la.U + lb.U)
    expect(BigInt(o.totals.settled)).toBe(lb.S)
    expect(BigInt(o.totals.pending)).toBe(la.S)
    expect(BigInt(o.totals.openDeposits)).toBe(D)
    expect(o.byModel.map((m) => m.model).sort()).toEqual([MODEL, 'meter-chat-2'])
    expect(o.byModel.reduce((s, m) => s + BigInt(m.revenue), 0n)).toBe(la.U + lb.U)
    expect(o.byDay).toHaveLength(1)
    expect(o.models.map((m) => m.id)).toEqual([MODEL, 'meter-chat-2'])
    expect(o.sessions.find((s) => s.sessionId === la.sessionId)).toMatchObject({ funder, status: 'open', requests: 2 })
    expect(JSON.stringify(o)).not.toMatch(/signature|commitment_pubkey/)
  })

  it('pauses a model and changes prices for new sessions only, kept across restarts', async () => {
    const store = new Store(':memory:')
    const gw = makeGateway({ ADMIN_TOKEN: TOKEN }, { models: MODELS, store })
    const before = makeClient(gw)
    await before.openSession({ deposit: D })

    // pause: gone from discovery, refused even in an open session
    expect((await setModel(gw, { model: 'meter-chat-2', enabled: false })).status).toBe(200)
    expect((await discovery(gw)).models.map((m) => m.id)).toEqual([MODEL])
    await expect(chat(before, 'meter-chat-2')).rejects.toThrow(/paused/)
    await setModel(gw, { model: 'meter-chat-2', enabled: true })
    expect((await discovery(gw)).models).toHaveLength(2)

    // price change: discovery and new sessions get it; the open session keeps its own
    expect((await setModel(gw, { model: MODEL, priceOut1k: '30000' })).status).toBe(200)
    expect((await discovery(gw)).models.find((m) => m.id === MODEL)!.priceOut1k).toBe('30000')
    const after = makeClient(gw)
    const la = await after.openSession({ deposit: D })
    const row = (id: string) => JSON.parse(store.getSession(id)!.prices) as Record<string, { out1k: string }>
    expect(row(la.sessionId)[MODEL]!.out1k).toBe('30000')
    expect(row(before.ledger!.sessionId)[MODEL]!.out1k).toBe('20000')

    // a restarted gateway on the same database keeps the change, until it is reset
    const again = makeGateway({ ADMIN_TOKEN: TOKEN }, { models: MODELS, store })
    const m = (await overview(again)).models.find((x) => x.id === MODEL)!
    expect(m).toMatchObject({ priceOut1k: '30000', configPriceOut1k: '20000', overridden: true })
    await setModel(again, { model: MODEL, reset: true })
    expect((await overview(again)).models.find((x) => x.id === MODEL)).toMatchObject({ priceOut1k: '20000', overridden: false })

    expect((await setModel(gw, { model: MODEL, priceOut1k: '0.5' })).status).toBe(400)
    expect((await setModel(gw, { model: 'nope', enabled: false })).status).toBe(404)
  })

  it('closes one session, or every idle one', async () => {
    const gw = makeGateway({ ADMIN_TOKEN: TOKEN, WINDOW_TOKENS: '256', METER_INTERVAL: '32' })
    const clients = [makeClient(gw), makeClient(gw), makeClient(gw)]
    const ledgers = []
    for (const c of clients) {
      ledgers.push(await c.openSession({ deposit: D }))
      await chat(c)
    }
    const r = await admin(gw, `/sessions/${ledgers[0]!.sessionId}/close`, { method: 'POST' })
    expect(r.status).toBe(200)
    expect(BigInt(((await r.json()) as { paid: string }).paid)).toBe(ledgers[0]!.S)

    const idle = await admin(gw, '/close-idle', { method: 'POST', body: JSON.stringify({ idleMs: 0 }) })
    expect(await idle.json()).toEqual({ closed: 2 })
    expect((await overview(gw)).totals.openSessions).toBe(0)
  })
})
