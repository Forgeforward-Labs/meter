import { describe, expect, it } from 'vitest'
import OpenAI from 'openai'
import { Keypair } from '@stellar/stellar-sdk'
import { auditReceipt, hashAnswer, verifyReceiptSignature, type ReceiptBundle, type ReceiptCheck, type SignedReceipt } from '@meter/protocol'
import { mockAnswer } from '../src/backends/mock'
import { GW, MODEL, makeClient, makeGateway } from './harness'

const D = 10_000_000n

function openai(client: ReturnType<typeof makeClient>) {
  return new OpenAI({ baseURL: `${GW}/v1`, apiKey: 'unused', fetch: client.fetch, maxRetries: 0 })
}

async function ask(ai: OpenAI, q: string): Promise<string> {
  const stream = await ai.chat.completions.create({ model: MODEL, stream: true, messages: [{ role: 'user', content: q }] })
  let text = ''
  for await (const chunk of stream) text += chunk.choices[0]?.delta?.content ?? ''
  return text
}

const failed = (checks: ReceiptCheck[]) => checks.filter((c) => c.ok !== true).map((c) => `${c.id}: ${c.detail}`)

describe('signed receipts', () => {
  it('signs every answer with the payee key; the client checks each and they add up to the session total', async () => {
    const gw = makeGateway({ WINDOW_TOKENS: '256', METER_INTERVAL: '32' })
    const seen: { bundle: ReceiptBundle; checks: ReceiptCheck[] }[] = []
    const errors: Error[] = []
    const client = makeClient(gw, { onReceipt: (bundle, checks) => seen.push({ bundle, checks }), onError: (e) => errors.push(e) })
    const ledger = await client.openSession({ deposit: D })
    const ai = openai(client)
    const questions = ['what is a channel?', 'how much does it cost?', 'tell me about stellar']
    for (const q of questions) expect(await ask(ai, q)).toBe(mockAnswer(q))

    expect(errors).toEqual([])
    expect(seen).toHaveLength(3)
    for (const [i, s] of seen.entries()) {
      expect(failed(s.checks)).toEqual([])
      expect(s.checks.map((c) => c.id)).toEqual(['signature', 'payee', 'answer', 'completion', 'prompt', 'promptTokens', 'cost'])
      expect(s.bundle.receipt.gateway).toBe(gw.payee)
      expect(s.bundle.receipt.channel).toBe(ledger.channel)
      expect(s.bundle.receipt.answerHash).toBe(hashAnswer(mockAnswer(questions[i]!)))
    }
    // the receipts' costs add up to the running total the last one states, which is the session's U
    const total = seen.reduce((a, s) => a + BigInt(s.bundle.receipt.cost), 0n)
    expect(total).toBe(ledger.U)
    expect(seen.at(-1)!.bundle.receipt.consumedAfter).toBe(ledger.U.toString())
    expect(client.receipts).toHaveLength(3)

    // the gateway serves the same receipts, one by one and per session
    const first = seen[0]!.bundle
    const one = (await (await gw.fetch(`${GW}/v1/receipts/${first.receipt.request}`)).json()) as SignedReceipt
    expect(one).toEqual({ receipt: first.receipt, signature: first.signature })
    const all = (await (await gw.fetch(`${GW}/v1/sessions/${ledger.sessionId}/receipts`)).json()) as { receipts: SignedReceipt[] }
    expect(all.receipts.map((r) => r.receipt.request)).toEqual(seen.map((s) => s.bundle.receipt.request))
    expect((await gw.fetch(`${GW}/v1/receipts/chatcmpl-nope`)).status).toBe(404)

    const settled = await client.closeSession()
    expect(settled.paid).toBe(BigInt(seen.at(-1)!.bundle.receipt.consumedAfter))
  })

  it('signs non-streamed answers too', async () => {
    const gw = makeGateway({ WINDOW_TOKENS: '512' })
    const seen: ReceiptCheck[][] = []
    const client = makeClient(gw, { onReceipt: (_b, checks) => seen.push(checks) })
    await client.openSession({ deposit: D })
    const r = await openai(client).chat.completions.create({ model: MODEL, messages: [{ role: 'user', content: 'hi' }] })
    expect(r.choices[0]?.message.content).toBe(mockAnswer('hi'))
    expect(seen).toHaveLength(1)
    expect(failed(seen[0]!)).toEqual([])
  })

  it('catches a changed receipt, a different answer and a signer that is not the payee', async () => {
    const gw = makeGateway({ WINDOW_TOKENS: '256', METER_INTERVAL: '32' })
    const client = makeClient(gw)
    await client.openSession({ deposit: D })
    await ask(openai(client), 'what is a channel?')
    const b = client.receipts[0]!

    const inflated = { ...b, receipt: { ...b.receipt, completionTokens: b.receipt.completionTokens + 1 } }
    expect(verifyReceiptSignature(inflated)).toBe(false)

    const checks = auditReceipt({ ...b, answer: `${b.answer} and more` }, { payee: Keypair.random().publicKey() })
    const by = Object.fromEntries(checks.map((c) => [c.id, c.ok]))
    expect(by).toMatchObject({ signature: true, payee: false, answer: false, prompt: true, cost: true })
    // without the text, the recounts are left unchecked rather than passed
    const bare = auditReceipt({ receipt: b.receipt, signature: b.signature })
    expect(bare.filter((c) => c.ok === null).map((c) => c.id)).toEqual(['answer', 'prompt'])
  })

  it("leaves receipts out when the signing key is not the payee's", async () => {
    const gw = makeGateway({ WINDOW_TOKENS: '256', METER_INTERVAL: '32' }, { payee: Keypair.random().publicKey(), signer: Keypair.random() })
    const client = makeClient(gw)
    await client.openSession({ deposit: D })
    expect(await ask(openai(client), 'hi')).toBe(mockAnswer('hi'))
    expect(client.receipts).toEqual([])
  })

  it("a dishonest gateway's receipt is proof against it", async () => {
    // one meter event, at the end, so the whole answer arrives before the client refuses
    const gw = makeGateway({ WINDOW_TOKENS: '4096', METER_INTERVAL: '100000', DISHONEST_OVERREPORT_PCT: '25' })
    const client = makeClient(gw, { onError: () => undefined })
    await client.openSession({ deposit: D })
    const q = 'tell me about stellar'
    await expect(ask(openai(client), q)).rejects.toThrow()
    const row = gw.store.db.prepare('SELECT receipt FROM requests').get() as { receipt: string }
    const signed = JSON.parse(row.receipt) as SignedReceipt
    const checks = auditReceipt({ ...signed, answer: mockAnswer(q), messages: [{ role: 'user', content: q }] }, { payee: gw.payee })
    const by = Object.fromEntries(checks.map((c) => [c.id, c.ok]))
    // signed by the payee, for this very answer, with an inflated count
    expect(by).toMatchObject({ signature: true, payee: true, answer: true, completion: false })
  })
})
