import { splitTokens } from '@meter/protocol'
import type { Backend, GenerateParams } from './types'

const ANSWERS: { match: RegExp; text: string }[] = [
  {
    match: /channel|commit|close|settle/i,
    text:
      'A payment channel is a contract that holds your deposit. While I stream, you sign cumulative commitments for exactly the tokens you counted, off-chain, so no transaction is needed per token. When the session closes, the gateway submits the highest commitment: it gets paid that amount, and the rest of the deposit goes back to you. Two transactions in total, however long we talk. If you stop signing, I stop streaming after one credit window, so neither side can lose more than that.',
  },
  {
    match: /stellar|xlm|soroban|mpp/i,
    text:
      "Meter runs on Stellar's Machine Payments Protocol in channel mode. Your client deploys a one-way-channel contract with a deposit, then every request settles through signed commitments that the gateway verifies by simulating the contract, with no fee. Stellar only sees the deploy and the close.",
  },
  {
    match: /price|cost|cheap|pay|token/i,
    text:
      'You pay per token, not per request. Prompt tokens cost 0.0005 XLM per thousand and completion tokens 0.002 XLM per thousand. A short answer costs less than a long one, and if you stop a response halfway, you only pay for the part you received.',
  },
]

const DEFAULT =
  "Here's the short version. This answer is being metered as it streams: every few tokens the gateway sends a meter event, your client checks the count against what it actually received, and signs a commitment for that amount. The gateway never runs more than one credit window ahead of your signatures."

export function mockAnswer(prompt: string): string {
  return ANSWERS.find((a) => a.match.test(prompt))?.text ?? DEFAULT
}

/** Deterministic model: picks a canned answer from the last user message and streams it one token at a time. */
export class MockBackend implements Backend {
  readonly name = 'mock'
  constructor(private readonly tokenMs: number) {}

  async *generate(p: GenerateParams): AsyncGenerator<string, 'stop' | 'length', void> {
    const last = [...p.messages].reverse().find((m) => m.role === 'user')
    const prompt = typeof last?.content === 'string' ? last.content : ''
    // `repeat:N` in the prompt makes the answer N times longer, for window tests.
    const rep = Number(/repeat:(\d+)/.exec(prompt)?.[1] ?? 1)
    const text = Array.from({ length: Math.min(rep, 50) }, () => mockAnswer(prompt)).join(' ')
    const pieces = splitTokens(text)
    const max = p.maxTokens ?? Number.POSITIVE_INFINITY
    for (let i = 0; i < pieces.length; i++) {
      if (p.signal.aborted) return 'stop'
      if (i >= max) return 'length'
      if (this.tokenMs > 0) await new Promise((r) => setTimeout(r, this.tokenMs))
      yield pieces[i]!
    }
    return 'stop'
  }
}
