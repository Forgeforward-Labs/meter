import { Keypair, hash } from '@stellar/stellar-sdk'
import type { Receipt, ReceiptBundle, SignedReceipt } from './schema'
import { costOf } from './units'
import { countPromptTokens, countTokens, textOf, type ChatMessageLike } from './tokenizer'
import { allowedSlack, withinTolerance } from './tolerance'

export const RECEIPT_DOMAIN = 'meter-receipt'

/**
 * The bytes the gateway signs: a JSON array with a domain tag and every field in a fixed
 * order, so neither side depends on how an object's keys happen to be ordered.
 */
export function receiptBytes(r: Receipt): Uint8Array {
  const fields = [
    RECEIPT_DOMAIN, r.v, r.gateway, r.network, r.channel, r.token, r.session, r.request, r.model,
    r.priceIn1k, r.priceOut1k, r.promptTokens, r.completionTokens, r.cost, r.consumedAfter,
    r.promptHash, r.answerHash, r.finish, r.at,
  ]
  return new TextEncoder().encode(JSON.stringify(fields))
}

export function signReceipt(key: Keypair, r: Receipt): SignedReceipt {
  return { receipt: r, signature: Buffer.from(key.sign(Buffer.from(receiptBytes(r)))).toString('hex') }
}

export function verifyReceiptSignature(s: SignedReceipt): boolean {
  try {
    return Keypair.fromPublicKey(s.receipt.gateway).verify(Buffer.from(receiptBytes(s.receipt)), Buffer.from(s.signature, 'hex'))
  } catch {
    return false
  }
}

const sha256 = (s: string) => Buffer.from(hash(Buffer.from(s, 'utf8'))).toString('hex')

/** sha256 of the answer text, hex. */
export function hashAnswer(text: string): string {
  return sha256(text)
}

/** sha256 of the prompt: each message's role and text, the parts that are counted and billed. */
export function hashPrompt(messages: readonly ChatMessageLike[]): string {
  return sha256(JSON.stringify(messages.map((m) => [m.role, textOf(m.content)])))
}

export interface ReceiptCheck {
  id: 'signature' | 'payee' | 'answer' | 'completion' | 'prompt' | 'promptTokens' | 'cost'
  label: string
  /** null: not checked, because the text it needs was not given */
  ok: boolean | null
  detail: string
}

const n = (x: number | bigint) => x.toLocaleString('en-US')

/**
 * Every check a third party can run on a receipt. The token recounts need the tokenizer
 * loaded (`loadTokenizer()`) and the text: without it those checks come back `ok: null`.
 * `payee` is what the gateway announces; without it the signer is only reported.
 */
export function auditReceipt(b: ReceiptBundle, opts: { payee?: string | undefined } = {}): ReceiptCheck[] {
  const r = b.receipt
  const out: ReceiptCheck[] = []
  const sigOk = verifyReceiptSignature(b)
  out.push({
    id: 'signature',
    label: 'Signed by the gateway',
    ok: sigOk,
    detail: sigOk ? `A valid ed25519 signature by ${r.gateway}.` : `The signature does not match ${r.gateway}: the receipt was changed or not signed by that key.`,
  })
  if (opts.payee !== undefined) {
    const same = opts.payee === r.gateway
    out.push({
      id: 'payee',
      label: 'Signer is the gateway\'s payee',
      ok: same,
      detail: same ? 'The gateway announces this account as its payee, the account its channels pay out to.' : `The gateway announces ${opts.payee} as its payee, not the signer.`,
    })
  }

  if (b.answer === undefined) {
    out.push({ id: 'answer', label: 'Answer matches the receipt', ok: null, detail: 'Add the answer text to check it.' })
  } else {
    const same = hashAnswer(b.answer) === r.answerHash
    out.push({ id: 'answer', label: 'Answer matches the receipt', ok: same, detail: same ? 'Its sha256 is the answerHash the gateway signed.' : 'This text is not what the gateway signed for: its sha256 differs.' })
    if (same) {
      const counted = countTokens(b.answer)
      const ok = withinTolerance(r.completionTokens, counted)
      const diff = r.completionTokens - counted
      out.push({
        id: 'completion',
        label: 'Completion tokens',
        ok,
        detail: diff === 0
          ? `The answer counts ${n(counted)} tokens, the number billed.`
          : ok
            ? `Billed ${n(r.completionTokens)}, the answer counts ${n(counted)} as a whole: within the ${n(allowedSlack(counted))}-token tolerance (counting each streamed piece can differ slightly).`
            : `Billed ${n(r.completionTokens)} but the answer counts ${n(counted)}: ${n(diff)} over, beyond the ${n(allowedSlack(counted))}-token tolerance.`,
      })
    }
  }

  if (b.messages === undefined) {
    out.push({ id: 'prompt', label: 'Prompt matches the receipt', ok: null, detail: 'The prompt is not included. A receipt file saved from the console carries it.' })
  } else {
    const same = hashPrompt(b.messages) === r.promptHash
    out.push({ id: 'prompt', label: 'Prompt matches the receipt', ok: same, detail: same ? 'Its sha256 is the promptHash the gateway signed.' : 'These messages are not what the gateway signed for.' })
    if (same) {
      const counted = countPromptTokens(b.messages)
      const ok = withinTolerance(r.promptTokens, counted)
      out.push({
        id: 'promptTokens',
        label: 'Prompt tokens',
        ok,
        detail: counted === r.promptTokens
          ? `The prompt counts ${n(counted)} tokens (text plus 4 per message), the number billed.`
          : `Billed ${n(r.promptTokens)}, the prompt counts ${n(counted)}${ok ? ': within tolerance.' : ': over-reported.'}`,
      })
    }
  }

  const inP = BigInt(r.priceIn1k)
  const outP = BigInt(r.priceOut1k)
  const priced = costOf(r.promptTokens, inP) + costOf(r.completionTokens, outP)
  const cost = BigInt(r.cost)
  // A model that failed before answering is charged nothing for the prompt (or part of it,
  // when a commitment had already covered it); anything else must be exactly the priced amount.
  const failedEarly = r.finish === 'error' && r.completionTokens === 0
  const costOk = failedEarly ? cost <= priced : cost === priced
  out.push({
    id: 'cost',
    label: 'Arithmetic',
    ok: costOk,
    detail: `${n(r.promptTokens)} × ${n(inP)} / 1000 + ${n(r.completionTokens)} × ${n(outP)} / 1000, each rounded up, is ${n(priced)} base units; the receipt charges ${n(cost)}.`
      + (costOk ? (failedEarly && cost < priced ? ' Less, because the model failed before answering.' : '') : ' They differ.'),
  })
  return out
}
