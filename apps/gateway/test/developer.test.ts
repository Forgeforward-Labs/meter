import { describe, expect, it } from 'vitest'
import OpenAI from 'openai'
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk'
import type { AuthChallenge, AuthToken, DeveloperOverview } from '@meter/protocol'
import { devChannelOpener } from '@meter/sdk'
import { GW, MODEL, makeClient, makeGateway } from './harness'

const D = 10_000_000n

type Gw = ReturnType<typeof makeGateway>

async function challenge(gw: Gw, account: string): Promise<AuthChallenge> {
  const res = await gw.fetch(`${GW}/v1/auth?account=${account}`)
  expect(res.status).toBe(200)
  return (await res.json()) as AuthChallenge
}

function sign(ch: AuthChallenge, kp: Keypair): string {
  const tx = TransactionBuilder.fromXDR(ch.transaction, ch.networkPassphrase)
  tx.sign(kp)
  return tx.toXDR()
}

async function exchange(gw: Gw, transaction: string): Promise<Response> {
  return gw.fetch(`${GW}/v1/auth`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ transaction }) })
}

async function signIn(gw: Gw, kp: Keypair): Promise<string> {
  const res = await exchange(gw, sign(await challenge(gw, kp.publicKey()), kp))
  expect(res.status).toBe(200)
  const t = (await res.json()) as AuthToken
  expect(t.account).toBe(kp.publicKey())
  return t.token
}

const me = (gw: Gw, token?: string) => gw.fetch(`${GW}/v1/me`, token ? { headers: { authorization: `Bearer ${token}` } } : {})

describe('developer dashboard', () => {
  it('signs a wallet in with a SEP-10 challenge, and refuses bad or replayed answers', async () => {
    const gw = makeGateway()
    const kp = Keypair.random()
    const ch = await challenge(gw, kp.publicKey())

    expect((await exchange(gw, ch.transaction)).status).toBe(401) // unsigned by the client
    expect((await exchange(gw, sign(ch, Keypair.random()))).status).toBe(401) // signed by someone else
    const signed = sign(ch, kp)
    expect((await exchange(gw, signed)).status).toBe(200)
    expect((await exchange(gw, signed)).status).toBe(401) // replay

    expect((await gw.fetch(`${GW}/v1/auth?account=nope`)).status).toBe(400)
    expect((await me(gw)).status).toBe(401)
    expect((await me(gw, 'G.1.forged')).status).toBe(401)
  })

  it("shows only the wallet's own sessions and usage, and lets it close them", async () => {
    const gw = makeGateway({ WINDOW_TOKENS: '256', METER_INTERVAL: '32' })
    const dev = Keypair.random()
    const other = Keypair.random()
    const client = makeClient(gw, { opener: devChannelOpener(GW, gw.fetch, { funder: dev.publicKey() }) })
    const ledger = await client.openSession({ deposit: D })
    const ai = new OpenAI({ baseURL: client.baseURL, apiKey: 'unused', fetch: client.fetch, maxRetries: 0 })
    for (const q of ['one', 'two']) await ai.chat.completions.create({ model: MODEL, messages: [{ role: 'user', content: q }] })
    // a session funded by somebody else
    await makeClient(gw, { opener: devChannelOpener(GW, gw.fetch, { funder: other.publicKey() }) }).openSession({ deposit: D })

    const token = await signIn(gw, dev)
    const o = (await (await me(gw, token)).json()) as DeveloperOverview
    expect(o.account).toBe(dev.publicKey())
    expect(o.channelMode).toBe('local')
    expect(o.sessions).toHaveLength(1)
    const s = o.sessions[0]!
    expect(s).toMatchObject({ sessionId: ledger.sessionId, status: 'open', requests: 2, models: [MODEL], streaming: false })
    expect(BigInt(s.consumed)).toBe(ledger.U)
    expect(o.totals).toMatchObject({ sessions: 1, openSessions: 1, requests: 2 })
    expect(BigInt(o.totals.openRemaining)).toBe(D - ledger.U)
    expect(o.byModel).toEqual([expect.objectContaining({ model: MODEL, requests: 2 })])
    expect(BigInt(o.byModel[0]!.cost)).toBe(ledger.U)
    expect(o.byDay).toHaveLength(1)
    expect(JSON.stringify(o)).not.toMatch(/signature|commitment_pubkey/)

    // the other wallet can neither see nor close it
    const otherToken = await signIn(gw, other)
    const close = (t: string) => gw.fetch(`${GW}/v1/me/sessions/${ledger.sessionId}/close`, { method: 'POST', headers: { authorization: `Bearer ${t}` } })
    expect((await close(otherToken)).status).toBe(404)

    const r = await close(token)
    expect(r.status).toBe(200)
    const settled = (await r.json()) as { paid: string; refunded: string }
    expect(BigInt(settled.paid)).toBe(ledger.S)
    const after = (await (await me(gw, token)).json()) as DeveloperOverview
    expect(after.sessions[0]!.status).toBe('closed')
    expect(after.totals.openSessions).toBe(0)
    expect(BigInt(after.totals.settled) + BigInt(after.totals.refunded)).toBe(D)
  })
})
