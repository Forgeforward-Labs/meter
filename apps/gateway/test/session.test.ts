import { describe, expect, it } from 'vitest'
import OpenAI from 'openai'
import { Keypair } from '@stellar/stellar-sdk'
import { costOf, countPromptTokens, signCommitment } from '@meter/protocol'
import { OverReportError, PayeeNotAllowedError, PriceTooHighError, BudgetExceededError, devChannelOpener } from '@meter/sdk'
import { mockAnswer } from '../src/backends/mock'
import { Store } from '../src/store'
import { GW, MODEL, makeClient, makeGateway } from './harness'
import type { Backend } from '../src/backends/types'
import type { GatewayStats } from '../src/sessions'

const D = 10_000_000n // 1 XLM

function openai(client: ReturnType<typeof makeClient>) {
  return new OpenAI({ baseURL: `${GW}/v1`, apiKey: 'unused', fetch: client.fetch, maxRetries: 0 })
}

describe('full metered session', () => {
  it('streams through the official OpenAI SDK, meters exactly, settles with two transactions', async () => {
    const gw = makeGateway({ WINDOW_TOKENS: '256', METER_INTERVAL: '32' })
    const client = makeClient(gw)
    const ledger = await client.openSession({ deposit: D })
    const ai = openai(client)

    let expectedU = 0n
    for (const q of ['what is a channel?', 'how much does it cost?', 'tell me about stellar']) {
      const stream = await ai.chat.completions.create({ model: MODEL, stream: true, messages: [{ role: 'user', content: q }] })
      let text = ''
      let finish: string | null = null
      for await (const chunk of stream) {
        text += chunk.choices[0]?.delta?.content ?? ''
        finish = chunk.choices[0]?.finish_reason ?? finish
      }
      expect(text).toBe(mockAnswer(q))
      expect(finish).toBe('stop')
      expectedU += costOf(countPromptTokens([{ role: 'user', content: q }]), 5_000n)
    }
    const view = gw.mgr.view(gw.mgr.get(ledger.sessionId))
    expect(BigInt(view.consumed)).toBe(ledger.U)
    expect(view.requests).toBe(3)
    // GW-4: U is exactly prompt + completion cost of what was delivered
    const rows = gw.store.db.prepare('SELECT * FROM requests').all() as { prompt_tokens: number; completion_tokens: number; cost: string }[]
    const sum = rows.reduce((a, r) => a + costOf(r.prompt_tokens, 5_000n) + costOf(r.completion_tokens, 20_000n), 0n)
    expect(BigInt(view.consumed)).toBe(sum)
    expect(expectedU < sum).toBe(true)

    const settled = await client.closeSession()
    // after each request the final event is signed, so S = U
    expect(settled.paid).toBe(ledger.U)
    expect(settled.refunded).toBe(D - ledger.U)
    expect(settled.txHash).toMatch(/^[0-9a-f]{64}$/)
    expect(gw.channels.txCount).toBe(2) // NF-1: deploy + close
    const ch = gw.channels.get(ledger.channel)!
    expect(ch.payouts).toEqual({ recipient: ledger.U, funder: D - ledger.U })
  })

  it('works against a self-hosted gateway behind a path prefix, given in OpenAI form', async () => {
    const gw = makeGateway({ WINDOW_TOKENS: '256', METER_INTERVAL: '32' })
    // A reverse proxy that serves the gateway under /meter and nothing else.
    const proxied = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(input instanceof Request ? input.url : String(input))
      if (!u.pathname.startsWith('/meter/')) return new Response('not found', { status: 404 })
      u.pathname = u.pathname.slice('/meter'.length)
      return gw.fetch(u.href, init)
    }) as typeof fetch
    const client = makeClient(gw, { gatewayUrl: `${GW}/meter/v1/`, fetch: proxied, opener: devChannelOpener(`${GW}/meter`, proxied) })
    expect(client.baseURL).toBe(`${GW}/meter/v1`)
    const ledger = await client.openSession({ deposit: D })
    const ai = new OpenAI({ baseURL: client.baseURL, apiKey: 'unused', fetch: client.fetch, maxRetries: 0 })
    const r = await ai.chat.completions.create({ model: MODEL, messages: [{ role: 'user', content: 'prefix' }] })
    expect(r.choices[0]?.message?.content).toBe(mockAnswer('prefix'))
    expect(ledger.U > 0n).toBe(true)
    const settled = await client.closeSession()
    expect(settled.paid).toBe(ledger.U)
  })

  it('GET /v1/stats reports real totals and the latest session, with no keys or addresses', async () => {
    const gw = makeGateway({ WINDOW_TOKENS: '256', METER_INTERVAL: '32' })
    const stats = async () => (await (await gw.fetch(`${GW}/v1/stats`)).json()) as GatewayStats
    expect(await stats()).toMatchObject({ sessions: 0, tokens: 0, transactions: 0, latest: null })

    const client = makeClient(gw)
    const ledger = await client.openSession({ deposit: D })
    const stream = await openai(client).chat.completions.create({ model: MODEL, stream: true, messages: [{ role: 'user', content: 'what is a channel?' }] })
    for await (const _ of stream) void _
    const rows = gw.store.db.prepare('SELECT prompt_tokens + completion_tokens AS n FROM requests').all() as { n: number }[]
    const tokens = rows.reduce((a, r) => a + r.n, 0)

    const open = await stats()
    expect(open).toMatchObject({ sessions: 1, closedSessions: 0, tokens, transactions: 1, consumed: ledger.U.toString() })
    expect(open.latest).toMatchObject({ tokens, consumed: ledger.U.toString(), signed: ledger.S.toString(), status: 'open', streaming: false, transactions: 1 })
    expect(open.commitments).toBeGreaterThan(0)
    expect(JSON.stringify(open)).not.toContain(ledger.channel)

    await client.closeSession()
    expect(await stats()).toMatchObject({ sessions: 1, closedSessions: 1, transactions: 2, latest: { status: 'closed', transactions: 2 } })
  })

  it('close waits for in-flight commitments when the chain is slow', async () => {
    const gw = makeGateway({ WINDOW_TOKENS: '256', METER_INTERVAL: '8' })
    // every commitment takes 50 ms, like a testnet simulation round trip
    const slow: typeof fetch = async (input, init) => {
      if (String(input).includes('/commitments')) await new Promise((r) => setTimeout(r, 50))
      return gw.fetch(input, init)
    }
    const client = makeClient({ ...gw, fetch: slow })
    const l = await client.openSession({ deposit: D })
    const s = await openai(client).chat.completions.create({ model: MODEL, stream: true, messages: [{ role: 'user', content: 'channel' }] })
    for await (const _ of s) void _
    expect(l.S).toBeLessThan(l.U) // commitments still queued
    const settled = await client.closeSession()
    expect(settled.paid).toBe(l.U)
  })

  it('serves non-streaming completions and signs the final amount', async () => {
    const gw = makeGateway({ WINDOW_TOKENS: '256' })
    const client = makeClient(gw)
    const ledger = await client.openSession({ deposit: D })
    const r = await openai(client).chat.completions.create({ model: MODEL, messages: [{ role: 'user', content: 'price?' }] })
    expect(r.choices[0]?.message.content).toBe(mockAnswer('price?'))
    expect(r.usage?.completion_tokens).toBeGreaterThan(0)
    const s = await client.closeSession()
    expect(s.paid).toBe(ledger.U)
  })

  it('GET /v1/models and /.well-known/meter', async () => {
    const gw = makeGateway()
    const models = await (await gw.fetch(`${GW}/v1/models`)).json()
    expect(models.data[0].id).toBe(MODEL)
    const d = await (await gw.fetch(`${GW}/.well-known/meter`)).json()
    expect(d.payee).toBe(gw.payee)
    expect(d.window).toBe(gw.settings.window.toString())
    expect(d.backend).toBe('mock')
    expect(d.asset).toEqual({ code: 'XLM' })
  })

  it('a USDC gateway announces the asset and its contract, and meters the same way', async () => {
    const gw = makeGateway({ ASSET: 'USDC' })
    const d = await (await gw.fetch(`${GW}/.well-known/meter`)).json()
    expect(d.asset).toEqual({ code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' })
    expect(d.token).toBe('CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA')
    const client = makeClient(gw)
    const l = await client.openSession({ deposit: D })
    const stream = await openai(client).chat.completions.create({ model: MODEL, stream: true, messages: [{ role: 'user', content: 'hi' }] })
    for await (const chunk of stream) void chunk
    expect(l.S).toBeGreaterThan(0n)
    const settled = await client.closeSession()
    expect(settled.paid).toBe(l.S)
  })
})

describe('credit window', () => {
  it('a client that stops signing receives at most W worth of tokens, then payment_required (GW-7)', async () => {
    const gw = makeGateway({ WINDOW_TOKENS: '40', METER_INTERVAL: '8', PAUSE_TIMEOUT_MS: '200' })
    const client = makeClient(gw)
    const ledger = await client.openSession({ deposit: D })
    client.paying = false
    const res = await client.fetch(`${GW}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, stream: true, messages: [{ role: 'user', content: 'channel repeat:5' }] }),
    })
    const body = await res.text()
    expect(body).toContain('"finish_reason":"payment_required"')
    const rt = gw.mgr.get(ledger.sessionId)
    expect(rt.S).toBe(0n)
    expect(rt.U).toBeLessThanOrEqual(gw.settings.window)
    expect(rt.U).toBe(ledger.U)
  })

  it('pauses at the window and resumes when the client signs again', async () => {
    const gw = makeGateway({ WINDOW_TOKENS: '40', METER_INTERVAL: '8', PAUSE_TIMEOUT_MS: '2000' })
    const client = makeClient(gw)
    await client.openSession({ deposit: D })
    client.paying = false
    setTimeout(() => {
      client.paying = true
      void client.sign(client.ledger!.U)
    }, 100)
    const res = await client.fetch(`${GW}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, stream: true, messages: [{ role: 'user', content: 'channel repeat:2' }] }),
    })
    const body = await res.text()
    expect(body).toContain('"finish_reason":"stop"')
  })

  it('forced 402 on a large prompt: client signs required and retries once (SDK-5)', async () => {
    const gw = makeGateway({ WINDOW_TOKENS: '8' })
    const client = makeClient(gw)
    await client.openSession({ deposit: D })
    const big = 'word '.repeat(4000) // prompt cost alone exceeds W
    const r = await openai(client).chat.completions.create({ model: MODEL, messages: [{ role: 'user', content: big }], max_tokens: 1 })
    expect(r.choices[0]?.finish_reason).toBe('length')
    expect(client.ledger!.S).toBeGreaterThanOrEqual(costOf(countPromptTokens([{ role: 'user', content: big }]), 5_000n))
  })
})

describe('adversarial', () => {
  it('rejects forged, replayed, lower and over-deposit commitments with distinct codes (GW-6)', async () => {
    const gw = makeGateway()
    const client = makeClient(gw)
    const l = await client.openSession({ deposit: D })
    const post = (amount: bigint, signature: string) =>
      gw.fetch(`${GW}/v1/sessions/${l.sessionId}/commitments`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amount: amount.toString(), signature }) }).then(async (r) => ({ status: r.status, body: await r.json() }))
    const forged = await post(100n, signCommitment(Keypair.random(), l.channel, 100n, 'stellar:testnet'))
    expect(forged).toMatchObject({ status: 400, body: { error: { code: 'commitment_invalid' } } })
    const wrongNet = await post(100n, signCommitment(client.commitmentKey, l.channel, 100n, 'stellar:pubnet'))
    expect(wrongNet.body.error.code).toBe('commitment_invalid')
    const good = signCommitment(client.commitmentKey, l.channel, 100n, 'stellar:testnet')
    expect((await post(100n, good)).status).toBe(200)
    expect((await post(100n, good)).body.error.code).toBe('commitment_not_increasing') // replay
    expect((await post(50n, signCommitment(client.commitmentKey, l.channel, 50n, 'stellar:testnet'))).body.error.code).toBe('commitment_not_increasing')
    expect((await post(D + 1n, signCommitment(client.commitmentKey, l.channel, D + 1n, 'stellar:testnet'))).body.error.code).toBe('commitment_exceeds_deposit')
    // a signature for another channel does not verify here
    const other = await makeClient(gw).openSession({ deposit: D })
    expect((await post(200n, signCommitment(client.commitmentKey, other.channel, 200n, 'stellar:testnet'))).body.error.code).toBe('commitment_invalid')
  })

  it('an over-reporting gateway gets no signature and the session is closed (SDK-3)', async () => {
    // backend that streams, while the "gateway" inflates meter events by 10%
    const gw = makeGateway({ WINDOW_TOKENS: '512', METER_INTERVAL: '32' })
    const lying: typeof fetch = async (input, init) => {
      const res = await gw.fetch(input, init)
      if (!res.body || !String(input).includes('chat/completions')) return res
      const text = await res.text()
      const inflated = text.replace(/event: meter\ndata: (\{.*?\})\n/g, (_m, j: string) => {
        const ev = JSON.parse(j)
        ev.tokens.completion = Math.ceil(ev.tokens.completion * 1.1) + 9
        ev.u = (BigInt(ev.u) * 11n / 10n + 1000n).toString()
        return `event: meter\ndata: ${JSON.stringify(ev)}\n`
      })
      return new Response(inflated, { status: res.status, headers: res.headers })
    }
    const errors: Error[] = []
    const client = makeClient({ ...gw, fetch: lying }, { onError: (e) => errors.push(e) })
    const l = await client.openSession({ deposit: D })
    const res = await client.fetch(`${GW}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: MODEL, stream: true, messages: [{ role: 'user', content: 'channel' }] }) })
    await expect(res.text()).rejects.toBeInstanceOf(OverReportError)
    expect(errors.some((e) => e instanceof OverReportError)).toBe(true)
    await new Promise((r) => setTimeout(r, 20))
    expect(gw.mgr.get(l.sessionId).S).toBe(0n)
    expect(gw.mgr.get(l.sessionId).status).toBe('closed')
  })

  it('rejects a channel with the wrong recipient (GW-3) and a low deposit', async () => {
    const gw = makeGateway()
    const k = Keypair.random()
    const wrong = gw.channels.create({ funder: 'G', recipient: Keypair.random().publicKey(), token: gw.cfg.TOKEN_CONTRACT, deposit: D, commitmentKey: k.publicKey() })
    const r = await gw.fetch(`${GW}/v1/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: wrong.channel, commitmentKey: k.publicKey() }) })
    expect(r.status).toBe(400)
    expect((await r.json()).error.code).toBe('channel_mismatch')
    const low = gw.channels.create({ funder: 'G', recipient: gw.payee, token: gw.cfg.TOKEN_CONTRACT, deposit: 10n, commitmentKey: k.publicKey() })
    const r2 = await gw.fetch(`${GW}/v1/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: low.channel, commitmentKey: k.publicKey() }) })
    expect((await r2.json()).error.code).toBe('deposit_too_low')
  })

  it('settles a session that spent nothing with a full refund, using the zero commitment', async () => {
    const gw = makeGateway()
    const m = makeClient(gw)
    const l = await m.openSession({ deposit: D })
    expect(gw.store.getSession(l.sessionId)!.last_signature).toMatch(/^[0-9a-f]{128}$/) // persisted at open
    const r = await m.closeSession()
    expect(r.txHash).toBeTruthy()
    expect(gw.channels.get(l.channel)!.payouts).toEqual({ recipient: 0n, funder: D })
    expect(gw.channels.txCount).toBe(2) // deploy + close
  })

  it('keeps the old behaviour for a client without a zero commitment, and refuses a bad one', async () => {
    const gw = makeGateway()
    const k = Keypair.random()
    const post = (channel: string, extra: object = {}) =>
      gw.fetch(`${GW}/v1/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel, commitmentKey: k.publicKey(), ...extra }) })
    const old = gw.channels.create({ funder: 'G', recipient: gw.payee, token: gw.cfg.TOKEN_CONTRACT, deposit: D, commitmentKey: k.publicKey() })
    const { sessionId } = (await (await post(old.channel)).json()) as { sessionId: string }
    const closed = await (await gw.fetch(`${GW}/v1/sessions/${sessionId}/close`, { method: 'POST' })).json()
    expect(closed.txHash).toBeNull()
    expect(gw.channels.get(old.channel)!.payouts).toBeUndefined()

    const ch = gw.channels.create({ funder: 'G', recipient: gw.payee, token: gw.cfg.TOKEN_CONTRACT, deposit: D, commitmentKey: k.publicKey() })
    const wrongAmount = signCommitment(k, ch.channel, 1n, gw.cfg.NETWORK)
    const r = await post(ch.channel, { zeroSignature: wrongAmount })
    expect(r.status).toBe(400)
    expect((await r.json()).error.code).toBe('commitment_invalid')
    const otherKey = signCommitment(Keypair.random(), ch.channel, 0n, gw.cfg.NETWORK)
    expect((await post(ch.channel, { zeroSignature: otherKey })).status).toBe(400)
    expect((await post(ch.channel, { zeroSignature: signCommitment(k, ch.channel, 0n, gw.cfg.NETWORK) })).status).toBe(200)
  })

  it('guard: payee allowlist, max price, budget throw typed errors before signing (SDK-4)', async () => {
    const gw = makeGateway()
    await expect(makeClient(gw, { guard: { budget: D, maxPriceOut1k: 50_000n, payees: ['GSOMEONEELSE'] } }).openSession({ deposit: D })).rejects.toBeInstanceOf(PayeeNotAllowedError)
    const cheap = makeClient(gw, { guard: { budget: D, maxPriceOut1k: 1n, payees: [gw.payee] } })
    await cheap.openSession({ deposit: D })
    // the OpenAI SDK wraps errors thrown by fetch as APIConnectionError with the original as `cause`
    const err = await openai(cheap).chat.completions.create({ model: MODEL, messages: [{ role: 'user', content: 'x' }] }).catch((e: unknown) => e)
    expect((err as { cause?: unknown }).cause).toBeInstanceOf(PriceTooHighError)
    const poor = makeClient(gw, { guard: { budget: 10n, maxPriceOut1k: 50_000n, payees: [gw.payee] } })
    await poor.openSession({ deposit: D })
    expect(() => poor.sign(11n)).toThrow(BudgetExceededError)
  })
})

describe('durability', () => {
  it('restart mid-session: close still settles the last verified S (GW-8)', async () => {
    const dir = await import('node:fs/promises').then((fs) => fs.mkdtemp(`${(process.env.TMPDIR ?? '/tmp').replace(/\/$/, '')}/meter-`))
    const path = `${dir}/meter.db`
    const store1 = new Store(path)
    const gw1 = makeGateway({ WINDOW_TOKENS: '256' }, { store: store1 })
    const client = makeClient(gw1)
    const l = await client.openSession({ deposit: D })
    await openai(client).chat.completions.create({ model: MODEL, messages: [{ role: 'user', content: 'channel' }] })
    await client.sign(l.U) // wait for the background commitment
    const S = l.S
    expect(S).toBeGreaterThan(0n)
    store1.close()

    // "restart": new process state, same DB and same chain
    const gw2 = makeGateway({ WINDOW_TOKENS: '256' }, { store: new Store(path), channels: gw1.channels, payee: gw1.payee })
    const r = await gw2.fetch(`${GW}/v1/sessions/${l.sessionId}/close`, { method: 'POST' })
    const body = await r.json()
    expect(body.paid).toBe(S.toString())
    expect(body.refunded).toBe((D - S).toString())
    expect(gw1.channels.get(l.channel)!.payouts!.recipient).toBe(S)
  })

  it('idle sessions auto-close (GW-9)', async () => {
    const gw = makeGateway()
    const client = makeClient(gw)
    const l = await client.openSession({ deposit: D })
    expect(await gw.mgr.closeIdle(60_000)).toBe(0)
    expect(await gw.mgr.closeIdle(-1)).toBe(1)
    expect(gw.mgr.get(l.sessionId).status).toBe('closed')
  })
})

describe('backends', () => {
  it('switching backend needs no code change (GW-10)', async () => {
    const echo: Backend = {
      name: 'echo',
      async *generate() {
        yield 'hello'
        yield ' world'
        return 'stop'
      },
    }
    const gw = makeGateway({}, { backend: echo })
    const client = makeClient(gw)
    await client.openSession({ deposit: D })
    const r = await openai(client).chat.completions.create({ model: MODEL, messages: [{ role: 'user', content: 'hi' }] })
    expect(r.choices[0]?.message.content).toBe('hello world')
  })
})

describe('upstream failures', () => {
  // fails on the first `failures` calls before sending anything, then answers
  const flaky = (failures: number, partial = false): Backend => {
    let calls = 0
    return {
      name: 'flaky',
      async *generate() {
        if (calls++ < failures) {
          if (partial) yield 'half an'
          throw new Error('upstream 429: rate-limited')
        }
        yield 'hello'
        yield ' world'
        return 'stop'
      },
    }
  }
  const msgs = [{ role: 'user' as const, content: 'what is a channel?' }]

  it('charges nothing when the model fails before answering, streamed or not', async () => {
    const gw = makeGateway({}, { backend: flaky(2) })
    const client = makeClient(gw)
    const l = await client.openSession({ deposit: D })
    const ai = openai(client)
    // streamed: the final meter event carries the released prompt, and the client follows it
    const st = await ai.chat.completions.create({ model: MODEL, stream: true, messages: msgs })
    let text = ''
    for await (const c of st) text += c.choices[0]?.delta?.content ?? ''
    expect(text).toBe('')
    expect(gw.mgr.get(l.sessionId).U).toBe(0n)
    expect(l.U).toBe(0n)
    expect(l.promptTokens).toBe(0)
    // non-streamed: an error, not an empty answer
    await expect(ai.chat.completions.create({ model: MODEL, messages: msgs })).rejects.toThrow('nothing was charged')
    expect(gw.mgr.get(l.sessionId).U).toBe(0n)
    expect(l.U).toBe(0n)
    const rows = gw.store.db.prepare("SELECT cost, finish_reason FROM requests ORDER BY started_at").all() as { cost: string; finish_reason: string }[]
    expect(rows).toEqual([{ cost: '0', finish_reason: 'error' }, { cost: '0', finish_reason: 'error' }])
    // the next answer is billed from zero, and the counts still agree
    const ok = await ai.chat.completions.create({ model: MODEL, messages: msgs })
    expect(ok.choices[0]?.message.content).toBe('hello world')
    const want = costOf(countPromptTokens(msgs), 5_000n) + costOf(ok.usage!.completion_tokens, 20_000n)
    expect(gw.mgr.get(l.sessionId).U).toBe(want)
    expect(l.U).toBe(want)
    expect((await client.closeSession()).paid).toBe(want)
  })

  it('still bills the prompt and the tokens sent when the model fails part way', async () => {
    const gw = makeGateway({}, { backend: flaky(1, true) })
    const client = makeClient(gw)
    const l = await client.openSession({ deposit: D })
    const st = await openai(client).chat.completions.create({ model: MODEL, stream: true, messages: msgs })
    let text = ''
    for await (const c of st) text += c.choices[0]?.delta?.content ?? ''
    expect(text).toBe('half an')
    const want = costOf(countPromptTokens(msgs), 5_000n) + costOf(2, 20_000n)
    expect(gw.mgr.get(l.sessionId).U).toBe(want)
    expect(l.U).toBe(want)
  })
})

describe('multiple models', () => {
  const echo = (name: string, text: string): Backend => ({
    name,
    async *generate(p) {
      yield `${text}:${p.upstreamModel}`
      return 'stop'
    },
  })
  const models = [
    { id: 'ollama/qwen', priceIn1k: 5_000n, priceOut1k: 20_000n, upstream: 'qwen', backend: 'ollama' as const },
    { id: 'openrouter/big', priceIn1k: 50_000n, priceOut1k: 200_000n, upstream: 'big:free', backend: 'openrouter' as const },
  ]

  it('routes each model to its backend, lists the backend, and charges each request at its own price', async () => {
    const gw = makeGateway({}, { models, backends: { ollama: echo('ollama', 'local'), openrouter: echo('openrouter', 'remote') } })
    const d = await (await gw.fetch(`${GW}/.well-known/meter`)).json()
    expect(d.models.map((m: { id: string; backend: string }) => `${m.id}@${m.backend}`)).toEqual(['ollama/qwen@ollama', 'openrouter/big@openrouter'])
    expect(d.backend).toBe('ollama, openrouter')
    // the window is sized by the most expensive model
    expect(BigInt(d.window)).toBe(costOf(gw.cfg.WINDOW_TOKENS, 200_000n))

    const client = makeClient(gw, { guard: { budget: 100_000_000n, maxPriceOut1k: 200_000n, payees: [gw.payee] } })
    await client.openSession({ deposit: D })
    const ai = openai(client)
    const msgs = [{ role: 'user' as const, content: 'hi' }]
    const a = await ai.chat.completions.create({ model: 'ollama/qwen', messages: msgs })
    expect(a.choices[0]?.message.content).toBe('local:qwen')
    const afterA = client.ledger!.U
    const b = await ai.chat.completions.create({ model: 'openrouter/big', messages: msgs })
    expect(b.choices[0]?.message.content).toBe('remote:big:free')
    const prompt = countPromptTokens(msgs)
    expect(afterA).toBe(costOf(prompt, 5_000n) + costOf(a.usage!.completion_tokens, 20_000n))
    expect(client.ledger!.U - afterA).toBe(costOf(prompt, 50_000n) + costOf(b.usage!.completion_tokens, 200_000n))
    const r = await client.closeSession()
    expect(r.paid).toBe(client.ledger!.U)
  })

  it('the client guard refuses a model priced above its limit before anything is sent', async () => {
    const gw = makeGateway({}, { models, backends: { ollama: echo('ollama', 'local'), openrouter: echo('openrouter', 'remote') } })
    const client = makeClient(gw, { guard: { budget: 100_000_000n, maxPriceOut1k: 20_000n, payees: [gw.payee] } })
    await client.openSession({ deposit: D })
    const err = await openai(client).chat.completions.create({ model: 'openrouter/big', messages: [{ role: 'user', content: 'hi' }] }).catch((e: { cause?: unknown }) => e.cause ?? e)
    expect(err).toBeInstanceOf(PriceTooHighError)
    expect(client.ledger!.U).toBe(0n)
  })
})

describe('cors', () => {
  it('allows the headers the OpenAI SDK sends from a browser', async () => {
    const gw = makeGateway()
    const r = await gw.fetch(`${GW}/v1/chat/completions`, {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-meter-session,x-stainless-os' },
    })
    expect(r.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('x-stainless-os')
    expect(r.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('x-meter-session')
  })
})
