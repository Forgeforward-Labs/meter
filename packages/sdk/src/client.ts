import { Keypair } from '@stellar/stellar-sdk'
import {
  CloseResponse,
  Discovery,
  METER_EVENT,
  METER_SESSION_HEADER,
  MeterEvent,
  allowedSlack,
  assetOf,
  auditReceipt,
  costOf,
  countPromptTokens,
  countTokens,
  loadTokenizer,
  signCommitment,
  withinTolerance,
  type AcceptedAsset,
  type ChatMessageLike,
  type ModelPrice,
  type ReceiptBundle,
  type ReceiptCheck,
} from '@meter/protocol'
import { DepositExhaustedError, GatewayError, OverReportError } from './errors'
import { Guard, type GuardConfig } from './guard'
import type { ChannelOpener } from './openers'
import { isGatewayCompletions, normalizeGatewayUrl } from './url'

export interface SessionLedger {
  sessionId: string
  channel: string
  deployTx: string
  deposit: bigint
  /** consumed, as this client counted it */
  U: bigint
  /** highest amount this client has signed and the gateway accepted */
  S: bigint
  promptTokens: number
  completionTokens: number
  status: 'open' | 'closing' | 'closed'
  /** the asset the channel holds (XLM, USDC, …) */
  asset: string
  /** prices this session is billed at, per model, in its asset; fixed when it opened */
  prices: Map<string, { in1k: bigint; out1k: bigint }>
  /** credit window W for this session, in its asset */
  window: bigint
}

export interface Settled {
  txHash: string | null
  paid: bigint
  refunded: bigint
}

export interface MeterClientOptions {
  /**
   * Any Meter gateway, yours included: `https://meter.example.com`, with or without
   * a trailing `/v1`, and with a path prefix if it sits behind a proxy.
   */
  gatewayUrl: string
  guard: GuardConfig
  opener: ChannelOpener
  /** ed25519 key for commitments; separate from the funding account. Random if omitted. */
  commitmentKey?: Keypair
  fetch?: typeof fetch
  /**
   * Every meter event the client accepted, with its own count of the same answer, so a UI can
   * show the gateway's figures next to the client's. Refused events arrive as OverReportError.
   */
  onMeter?: (ev: MeterEvent, ledger: SessionLedger, own: OwnCount) => void
  onCommit?: (amount: bigint, ledger: SessionLedger) => void
  onSettled?: (s: Settled) => void
  /**
   * The gateway's signed receipt for an answer, with the answer and prompt it covers and the
   * client's checks of it (signature, payee, hashes, token counts, arithmetic).
   */
  onReceipt?: (bundle: ReceiptBundle, checks: ReceiptCheck[]) => void
  onError?: (e: Error) => void
}

/** The client's own count of the answer a meter event describes. */
export interface OwnCount {
  /** completion tokens counted by the client so far in this answer */
  completion: number
  /** cumulative cost by the client's count (base units) */
  u: bigint
}

async function apiError(res: Response): Promise<GatewayError> {
  const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null
  return new GatewayError(body?.error?.code ?? 'http_error', body?.error?.message ?? res.statusText, res.status)
}

/**
 * Client side of a Meter session: opens the channel, signs commitments for what it
 * actually received, and exposes `fetch` as a drop-in for the OpenAI SDK.
 */
export class MeterClient {
  readonly guard: Guard
  readonly commitmentKey: Keypair
  /** The gateway, normalized: no trailing slash, no `/v1`. */
  readonly gatewayUrl: string
  /** Pass as the OpenAI SDK's `baseURL`: `${gatewayUrl}/v1`. */
  readonly baseURL: string
  discovery: Discovery | null = null
  ledger: SessionLedger | null = null
  /** Demo switch: when false, the client stops signing (the gateway pauses, then aborts). */
  paying = true
  /** Every receipt the gateway signed in this client's sessions, with the text it covers. */
  readonly receipts: ReceiptBundle[] = []
  private readonly f: typeof fetch
  private queue: Promise<void> = Promise.resolve()
  private pendingTarget = 0n
  private readonly o: MeterClientOptions

  constructor(o: MeterClientOptions) {
    this.o = o
    this.gatewayUrl = normalizeGatewayUrl(o.gatewayUrl)
    this.baseURL = `${this.gatewayUrl}/v1`
    this.guard = new Guard(o.guard)
    this.commitmentKey = o.commitmentKey ?? Keypair.random()
    this.f = o.fetch ?? globalThis.fetch.bind(globalThis)
  }

  async discover(): Promise<Discovery> {
    const res = await this.f(`${this.gatewayUrl}/.well-known/meter`)
    if (!res.ok) throw await apiError(res)
    this.discovery = Discovery.parse(await res.json())
    this.guard.checkPayee(this.discovery)
    return this.discovery
  }

  /**
   * The asset to pay in: `code` from the gateway's accepted list (XLM, USDC, …), or its
   * pricing asset. Throws if the gateway does not accept it or has no fresh rate for it.
   */
  terms(d: Discovery, code?: string): AcceptedAsset {
    const own = assetOf(d).code
    const list: AcceptedAsset[] = d.assets ?? [{ code: own, token: d.token, models: d.models, window: d.window, minDeposit: d.minDeposit, available: true }]
    const a = code ? list.find((x) => x.code === code) : list[0]
    if (!a) throw new GatewayError('channel_mismatch', `this gateway does not accept ${code} (it takes ${list.map((x) => x.code).join(', ')})`, 400)
    if (!a.available) throw new GatewayError('asset_unavailable', `${a.code} is not accepted right now: ${a.reason ?? 'no exchange rate'}`, 503)
    return a
  }

  /** Deploy a channel with `deposit` and register it with the gateway (SDK-1). `asset` picks what to pay in. */
  async openSession(p: { deposit: bigint; asset?: string }): Promise<SessionLedger> {
    // The tokenizer (~2 MB) loads alongside discovery, only once a session is wanted.
    const [d] = await Promise.all([this.discovery ?? this.discover(), loadTokenizer()])
    const a = this.terms(d, p.asset)
    if (p.deposit < BigInt(a.minDeposit)) throw new GatewayError('deposit_too_low', `minimum deposit is ${a.minDeposit} (${a.code})`, 400)
    const opened = await this.o.opener.open({ deposit: p.deposit, recipient: d.payee, token: a.token, commitmentKey: this.commitmentKey.publicKey(), discovery: d })
    const res = await this.f(`${this.gatewayUrl}/v1/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // A commitment for 0 lets the gateway settle (and refund everything) even if nothing is spent.
      body: JSON.stringify({ channel: opened.channel, commitmentKey: this.commitmentKey.publicKey(), zeroSignature: signCommitment(this.commitmentKey, opened.channel, 0n, d.network) }),
    })
    if (!res.ok) throw await apiError(res)
    const body = (await res.json()) as { sessionId: string; deposit: string; asset?: string | null; window?: string; prices?: Record<string, { in1k: string; out1k: string }> }
    // The gateway states the prices it locked for this session; refuse any above what the guard allows.
    const quoted = body.prices
      ? Object.entries(body.prices).map(([id, x]) => ({ id, priceIn1k: x.in1k, priceOut1k: x.out1k }))
      : a.models
    const prices = new Map(quoted.map((m) => [m.id, { in1k: BigInt(m.priceIn1k), out1k: BigInt(m.priceOut1k) }]))
    this.ledger = { sessionId: body.sessionId, channel: opened.channel, deployTx: opened.txHash, deposit: BigInt(body.deposit), U: 0n, S: 0n, promptTokens: 0, completionTokens: 0, status: 'open', asset: body.asset ?? a.code, prices, window: BigInt(body.window ?? a.window) }
    this.pendingTarget = 0n
    return this.ledger
  }

  private requireLedger(): SessionLedger {
    if (!this.ledger || this.ledger.status !== 'open') throw new GatewayError('session_not_found', 'no open session', 404)
    return this.ledger
  }

  /** This session's price for `model`, checked against the guard before anything is signed. */
  private price(model: string): ModelPrice {
    const p = this.ledger?.prices.get(model)
    const m: ModelPrice | undefined = p ? { id: model, priceIn1k: p.in1k.toString(), priceOut1k: p.out1k.toString() } : this.discovery?.models.find((x) => x.id === model)
    if (!m) throw new GatewayError('model_not_found', `unknown model ${model}`, 404)
    this.guard.checkPrice(m)
    return m
  }

  /** Sign a cumulative commitment for `amount` and submit it. Serialized; lower targets are skipped. */
  sign(amount: bigint): Promise<void> {
    const l = this.requireLedger()
    if (amount > l.deposit) amount = l.deposit
    this.guard.checkSign(amount) // throws before any signature
    if (amount <= this.pendingTarget) return this.queue
    this.pendingTarget = amount
    const run = async () => {
      if (amount <= l.S || l.status !== 'open') return
      const d = this.discovery!
      const signature = signCommitment(this.commitmentKey, l.channel, amount, d.network)
      const res = await this.f(`${this.gatewayUrl}/v1/sessions/${l.sessionId}/commitments`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ amount: amount.toString(), signature }),
      })
      if (!res.ok) {
        const e = await apiError(res)
        if (e.code === 'commitment_not_increasing') return
        throw e
      }
      l.S = amount
      this.o.onCommit?.(amount, l)
    }
    this.queue = this.queue.then(run, run)
    return this.queue
  }

  private background(amount: bigint): void {
    if (!this.paying) return
    this.sign(amount).catch((e: unknown) => this.o.onError?.(e as Error))
  }

  /** Check a meter event against this client's own count; sign it if within tolerance (SDK-3). */
  private onMeterEvent(ev: MeterEvent, ownCompletion: number, ownU: bigint, out1k: bigint, promptTokens: number): void {
    const l = this.requireLedger()
    const claimedU = BigInt(ev.u)
    const okTokens = withinTolerance(ev.tokens.completion, ownCompletion) && withinTolerance(ev.tokens.prompt, promptTokens)
    const okU = claimedU <= ownU + costOf(allowedSlack(ownCompletion), out1k)
    if (!okTokens || !okU) {
      const err = new OverReportError({ tokens: ev.tokens.completion, u: claimedU }, { tokens: ownCompletion, u: ownU })
      this.o.onError?.(err)
      void this.closeSession().catch(() => undefined)
      throw err
    }
    this.o.onMeter?.(ev, l, { completion: ownCompletion, u: ownU })
    // Never sign above what was received; the gateway's figure is accepted only up to own count + slack.
    this.background(claimedU)
  }

  /** Check the receipt on a final meter event against what this client sent and received. */
  private onReceipt(ev: MeterEvent, answer: string, messages: ChatMessageLike[]): void {
    if (!ev.final || !ev.receipt) return
    const bundle: ReceiptBundle = { ...ev.receipt, answer, messages: messages.map((m) => ({ role: m.role, content: m.content })), gatewayUrl: this.gatewayUrl }
    const checks = auditReceipt(bundle, { payee: this.discovery?.payee })
    this.receipts.push(bundle)
    this.o.onReceipt?.(bundle, checks)
    const bad = checks.filter((c) => c.ok === false)
    if (bad.length) this.o.onError?.(new Error(`receipt ${ev.receipt.receipt.request} failed: ${bad.map((c) => c.label).join(', ')}`))
  }

  /**
   * fetch wrapper: pass as `fetch` to the OpenAI SDK (SDK-2). Only chat completions on
   * this client's gateway are metered and paid; any other request goes out untouched,
   * so the session id and commitments never reach another host.
   */
  readonly fetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!isGatewayCompletions(url, this.gatewayUrl)) return this.f(input, init)
    const l = this.requireLedger()
    const rawBody = init?.body ?? (input instanceof Request ? await input.clone().text() : undefined)
    if (typeof rawBody !== 'string') throw new TypeError('meterFetch needs a JSON string body')
    const req = JSON.parse(rawBody) as { model: string; messages: ChatMessageLike[]; stream?: boolean }
    const price = this.price(req.model)
    const in1k = BigInt(price.priceIn1k)
    const out1k = BigInt(price.priceOut1k)
    const promptTokens = countPromptTokens(req.messages)
    const promptCost = costOf(promptTokens, in1k)
    if (l.U + promptCost > l.deposit) throw new DepositExhaustedError('deposit cannot cover this prompt')

    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    headers.set(METER_SESSION_HEADER, l.sessionId)
    const send = () => this.f(url, { ...init, method: 'POST', headers, body: rawBody })

    let res = await send()
    if (res.status === 402) {
      // SDK-5: sign the required cumulative amount (if it matches our own count) and retry once.
      const body = (await res.json().catch(() => null)) as { required?: string; error?: { message?: string } } | null
      if (!body?.required) throw new DepositExhaustedError(body?.error?.message ?? 'payment required')
      const required = BigInt(body.required)
      if (required > l.U + promptCost + costOf(allowedSlack(0), out1k)) {
        throw new OverReportError({ tokens: promptTokens, u: required }, { tokens: promptTokens, u: l.U + promptCost })
      }
      if (!this.paying) throw new GatewayError('payment_required', 'client is not paying', 402)
      await this.sign(required)
      res = await send()
    }
    if (!res.ok) return res

    const base = l.U
    l.U = base + promptCost
    l.promptTokens += promptTokens
    const ownU = (completion: number) => base + promptCost + costOf(completion, out1k)

    if (!req.stream || !res.body) {
      const json = (await res.json()) as { choices?: { message?: { content?: string } }[]; meter?: MeterEvent }
      const completion = countTokens(json.choices?.[0]?.message?.content ?? '')
      l.U = ownU(completion)
      l.completionTokens += completion
      if (json.meter) {
        const ev = MeterEvent.parse(json.meter)
        this.onMeterEvent(ev, completion, l.U, out1k, promptTokens)
        this.onReceipt(ev, json.choices?.[0]?.message?.content ?? '', req.messages)
      }
      const { meter: _drop, ...rest } = json
      void _drop
      return new Response(JSON.stringify(rest), { status: res.status, headers: res.headers })
    }

    // Streaming: count every delta, verify each meter event, strip meter events so the OpenAI SDK sees plain chunks.
    let completion = 0
    let answer = ''
    let buf = ''
    const dec = new TextDecoder()
    const enc = new TextEncoder()
    const handleBlock = (block: string, ctrl: TransformStreamDefaultController<Uint8Array>) => {
      let event: string | null = null
      const data: string[] = []
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      }
      const payload = data.join('\n')
      if (event === METER_EVENT) {
        const ev = MeterEvent.parse(JSON.parse(payload))
        this.onMeterEvent(ev, completion, ownU(completion), out1k, promptTokens)
        // The upstream failed before any output and the gateway released the prompt: follow it
        // down (never below what is already signed), so the next request is counted from there.
        if (ev.final && ev.finishReason === 'error' && completion === 0 && BigInt(ev.u) < l.U) {
          l.U = BigInt(ev.u) > l.S ? BigInt(ev.u) : l.S
          l.promptTokens -= promptTokens
        }
        this.onReceipt(ev, answer, req.messages)
        return
      }
      if (payload && payload !== '[DONE]') {
        const chunk = JSON.parse(payload) as { choices?: { delta?: { content?: string } }[] }
        const text = chunk.choices?.[0]?.delta?.content
        if (text) {
          const n = countTokens(text)
          completion += n
          answer += text
          l.completionTokens += n
          l.U = ownU(completion)
        }
      }
      ctrl.enqueue(enc.encode(`${block}\n\n`))
    }
    const body = res.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform: (bytes, ctrl) => {
          buf += dec.decode(bytes, { stream: true })
          let i: number
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i)
            buf = buf.slice(i + 2)
            if (block.trim()) handleBlock(block, ctrl)
          }
        },
        flush: (ctrl) => {
          if (buf.trim()) handleBlock(buf, ctrl)
        },
      }),
    )
    return new Response(body, { status: res.status, headers: res.headers })
  }

  /** Wait for pending commitments, then settle on-chain (SDK-6). */
  async closeSession(): Promise<Settled> {
    const l = this.ledger
    if (!l) throw new GatewayError('session_not_found', 'no session', 404)
    // Let queued commitments land first: the gateway settles with the highest one it holds.
    await this.queue.catch(() => undefined)
    if (l.status === 'open') l.status = 'closing'
    await this.queue.catch(() => undefined)
    const res = await this.f(`${this.gatewayUrl}/v1/sessions/${l.sessionId}/close`, { method: 'POST' })
    if (!res.ok) throw await apiError(res)
    const r = CloseResponse.parse(await res.json())
    const settled: Settled = { txHash: r.txHash, paid: BigInt(r.paid), refunded: BigInt(r.refunded) }
    if (settled.paid > l.S) this.o.onError?.(new Error(`gateway reports paid ${settled.paid} above signed ${l.S}`))
    if (settled.refunded !== l.deposit - settled.paid) this.o.onError?.(new Error('refund does not equal deposit - paid'))
    l.status = 'closed'
    this.o.onSettled?.(settled)
    return settled
  }
}
