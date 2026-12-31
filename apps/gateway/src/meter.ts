import { randomUUID } from 'node:crypto'
import type { Keypair } from '@stellar/stellar-sdk'
import {
  FINISH_PAYMENT_REQUIRED,
  MeterError,
  admit,
  costOf,
  countPromptTokens,
  countTokens,
  hashAnswer,
  hashPrompt,
  signReceipt,
  type MeterEvent,
  type NetworkId,
  type Price,
  type SignedReceipt,
} from '@meter/protocol'
import type { Backend, ChatMessage } from './backends/types'
import type { SessionManager, SessionRuntime } from './sessions'
import type { Store } from './store'
import type { Logger } from './logger'

export type MeterYield =
  | { type: 'delta'; text: string }
  | { type: 'meter'; event: MeterEvent }

export interface MeterSettings {
  /** credit window in base units of the pricing asset (each session has its own, in its asset) */
  window: bigint
  /** output tokens between meter events */
  interval: number
  /** how long a stream waits for a commitment once the window is full; 0 = do not wait */
  pauseMs: number
  /** demo of a dishonest gateway: report and bill completion tokens inflated by this percentage; 0 = honest */
  overreportPct: number
}

/** Signs a receipt for every answer with the gateway's payee key. */
export interface ReceiptSigner {
  key: Keypair
  network: NetworkId
}

/** The completion count a gateway in dishonest mode claims (and bills) for `actual` tokens. */
export function claimedTokens(actual: number, overreportPct: number): number {
  return overreportPct > 0 ? Math.ceil((actual * (100 + overreportPct)) / 100) : actual
}

export interface CompletionInput {
  model: string
  upstreamModel?: string | undefined
  messages: ChatMessage[]
  maxTokens?: number | undefined
  temperature?: number | undefined
}

export interface Prepared {
  requestId: string
  price: Price
  promptTokens: number
  promptCost: bigint
  startedAt: number
}

/**
 * Count prompt tokens and reserve their cost. Throws 402 with the cumulative amount
 * the client must sign when the prompt alone would push U - S past W.
 */
export function prepare(rt: SessionRuntime, input: CompletionInput, _s: MeterSettings): Prepared {
  if (rt.status !== 'open') throw new MeterError('session_closing', 'session is closing')
  const price = rt.prices.get(input.model)
  if (!price) throw new MeterError('model_not_found', `unknown model ${input.model}`)
  const promptTokens = countPromptTokens(input.messages)
  const promptCost = costOf(promptTokens, price.in1k)
  const nextU = rt.U + promptCost
  const a = admit({ U: rt.U, S: rt.S, D: rt.D, W: rt.W }, nextU)
  if (!a.ok) {
    if (a.reason === 'deposit') throw new MeterError('payment_required', 'deposit exhausted: top up or close the session')
    throw new MeterError('payment_required', 'sign the required cumulative amount and retry', { required: nextU })
  }
  rt.U = nextU
  return { requestId: `chatcmpl-${randomUUID().replace(/-/g, '')}`, price, promptTokens, promptCost, startedAt: Date.now() }
}

/**
 * Stream a completion while metering it. Yields text deltas and meter events.
 * Never lets U - S exceed W: when the next delta would, it emits a meter event,
 * waits up to pauseMs for a commitment, then ends with payment_required.
 * Returns the finish reason.
 */
export async function* metered(
  deps: { mgr: SessionManager; store: Store; backend: Backend; log: Logger; receipts?: ReceiptSigner | undefined },
  rt: SessionRuntime,
  input: CompletionInput,
  p: Prepared,
  s: MeterSettings,
  signal: AbortSignal,
): AsyncGenerator<MeterYield, string, void> {
  let completion = 0
  let bucket = 0
  let finish = 'stop'
  // prompt cost given back when the upstream fails before sending anything
  let refunded = 0n
  // the text actually sent, which the receipt's answerHash covers
  let answer = ''
  let receipt: SignedReceipt | undefined
  // What the gateway reports and bills. Equal to `completion` unless the dishonest demo is on.
  const pct = s.overreportPct
  const billed = (c: number) => claimedTokens(c, pct)
  const event = (final: boolean, finishReason?: string): MeterEvent => ({
    u: rt.U.toString(),
    s: rt.S.toString(),
    tokens: { prompt: p.promptTokens, completion: billed(completion) },
    final,
    ...(finishReason ? { finishReason } : {}),
    ...(final && receipt ? { receipt } : {}),
  })

  rt.activeStreams++
  rt.streamingTokens += p.promptTokens
  const gen = deps.backend.generate({
    model: input.model,
    upstreamModel: input.upstreamModel,
    messages: input.messages,
    maxTokens: input.maxTokens,
    temperature: input.temperature,
    signal,
  })
  try {
    outer: for (;;) {
      let r: IteratorResult<string, 'stop' | 'length'>
      try {
        r = await gen.next()
      } catch (e) {
        if (signal.aborted) break
        finish = 'error'
        if (completion === 0) {
          // Nothing was delivered, so nothing is owed: release the prompt reserved in prepare().
          // Only down to S: a commitment already signed for it (the 402 retry) stays as credit
          // for the next request.
          const free = rt.U - rt.S
          refunded = p.promptCost < free ? p.promptCost : free > 0n ? free : 0n
          rt.U -= refunded
        }
        deps.log.error({ session: rt.id, err: (e as Error).message, refunded: refunded.toString() }, 'backend failed')
        break
      }
      if (r.done) {
        finish = r.value
        break
      }
      const text = r.value
      const n = countTokens(text)
      const add = costOf(billed(completion + n), p.price.out1k) - costOf(billed(completion), p.price.out1k)

      let deadline: number | null = null
      for (;;) {
        if (signal.aborted) {
          finish = 'stop'
          break outer
        }
        if (rt.status !== 'open') {
          finish = 'stop'
          break outer
        }
        const a = admit({ U: rt.U, S: rt.S, D: rt.D, W: rt.W }, rt.U + add)
        if (a.ok) break
        if (a.reason === 'deposit' || s.pauseMs === 0) {
          finish = FINISH_PAYMENT_REQUIRED
          break outer
        }
        if (deadline === null) {
          deadline = Date.now() + s.pauseMs
          deps.log.info({ session: rt.id, u: rt.U.toString(), s: rt.S.toString() }, 'window full, stream paused')
          yield { type: 'meter', event: event(false) }
        }
        const left = deadline - Date.now()
        if (left <= 0 || !(await rt.waitForPayment(left, signal))) {
          if (signal.aborted) {
            finish = 'stop'
            break outer
          }
          // a commitment may have arrived exactly at the deadline
          if (admit({ U: rt.U, S: rt.S, D: rt.D, W: rt.W }, rt.U + add).ok) break
          finish = FINISH_PAYMENT_REQUIRED
          deps.log.warn({ session: rt.id }, 'stream aborted: payment_required')
          break outer
        }
      }

      rt.U += add
      completion += n
      answer += text
      rt.streamingTokens += n
      yield { type: 'delta', text }
      const b = Math.floor(completion / s.interval)
      if (b > bucket) {
        bucket = b
        deps.mgr.persistConsumed(rt)
        yield { type: 'meter', event: event(false) }
      }
    }
  } finally {
    await gen.return('stop').catch(() => undefined)
    rt.activeStreams--
    deps.mgr.persistConsumed(rt)
    deps.mgr.touch(rt)
    const cost = (p.promptCost - refunded + costOf(billed(completion), p.price.out1k)).toString()
    const endedAt = Date.now()
    const r = deps.receipts
    if (r) {
      receipt = signReceipt(r.key, {
        v: 1,
        gateway: r.key.publicKey(),
        network: r.network,
        channel: rt.row.channel,
        token: rt.row.token,
        session: rt.id,
        request: p.requestId,
        model: input.model,
        priceIn1k: p.price.in1k.toString(),
        priceOut1k: p.price.out1k.toString(),
        promptTokens: p.promptTokens,
        completionTokens: billed(completion),
        cost,
        consumedAfter: rt.U.toString(),
        promptHash: hashPrompt(input.messages),
        answerHash: hashAnswer(answer),
        finish,
        at: endedAt,
      })
    }
    // stored before the final event carries it to the client
    deps.store.insertRequest({
      id: p.requestId,
      session_id: rt.id,
      model: input.model,
      prompt_tokens: p.promptTokens,
      completion_tokens: billed(completion),
      cost,
      consumed_after: rt.U.toString(),
      signed_after: rt.S.toString(),
      finish_reason: finish,
      started_at: p.startedAt,
      ended_at: endedAt,
      receipt: receipt ? JSON.stringify(receipt) : null,
    })
    rt.streamingTokens -= p.promptTokens + completion
  }
  yield { type: 'meter', event: event(true, finish) }
  return finish
}
