import { z } from 'zod'

/** Amounts cross the wire as decimal strings of base units. */
export const Amount = z.string().regex(/^\d+$/, 'amount must be a base-unit integer string')

export const NetworkId = z.enum(['stellar:testnet', 'stellar:pubnet'])
export type NetworkId = z.infer<typeof NetworkId>

export const ModelPrice = z.object({
  id: z.string(),
  priceIn1k: Amount,
  priceOut1k: Amount,
  /** which backend serves it: mock, ollama, openrouter or openai (display only) */
  backend: z.string().optional(),
})
export type ModelPrice = z.infer<typeof ModelPrice>

/** One asset a gateway accepts channels in, with its prices and limits in that asset. */
export const AcceptedAsset = z.object({
  code: z.string(),
  issuer: z.string().optional(),
  /** its Stellar Asset Contract: deploy the channel with this token */
  token: z.string(),
  models: z.array(ModelPrice),
  /** credit window in this asset's base units */
  window: Amount,
  minDeposit: Amount,
  /** pricing asset -> this one; absent for the pricing asset itself */
  rate: z.object({ num: Amount, den: Amount, at: z.number() }).optional(),
  /** false while no fresh rate is known: opening in it is refused */
  available: z.boolean(),
  reason: z.string().optional(),
})
export type AcceptedAsset = z.infer<typeof AcceptedAsset>

/** GET /.well-known/meter */
export const Discovery = z.object({
  version: z.literal(1),
  payee: z.string(),
  network: NetworkId,
  token: z.string(),
  decimals: z.number().int(),
  /** the asset `token` holds: XLM, or a classic asset such as USDC (absent from older gateways: XLM) */
  asset: z.object({ code: z.string(), issuer: z.string().optional() }).optional(),
  /**
   * Every asset the gateway accepts, the pricing asset (the one above) first. Prices in the
   * others follow a live exchange rate and are fixed for a session when it opens.
   */
  assets: z.array(AcceptedAsset).optional(),
  models: z.array(ModelPrice).min(1),
  /** every provider the gateway knows, on or off, so clients can say how to enable one */
  providers: z.array(z.object({ id: z.string(), label: z.string(), enabled: z.boolean(), hint: z.string().optional() })).optional(),
  /** credit window in base units, computed from windowTokens at the highest output price */
  window: Amount,
  windowTokens: z.number().int().positive(),
  meterInterval: z.number().int().positive(),
  minDeposit: Amount,
  channelMode: z.enum(['local', 'stellar']),
  /** what answers: `mock`, or `openai:<upstream model>` */
  backend: z.string().optional(),
  channelWasmHash: z.string().nullable(),
})
export type Discovery = z.infer<typeof Discovery>

/** POST /v1/sessions */
export const OpenSessionRequest = z.object({
  channel: z.string().min(1),
  /** ed25519 public key (G... strkey) whose signatures the channel accepts */
  commitmentKey: z.string().min(1),
  /**
   * Signature over the commitment for amount 0. Lets the gateway close the channel even if
   * nothing is spent, so the whole deposit goes back to the funder in the close transaction.
   */
  zeroSignature: z.string().regex(/^[0-9a-f]{128}$/i, 'signature must be 64 bytes hex').optional(),
})
export type OpenSessionRequest = z.infer<typeof OpenSessionRequest>

export const SessionStatus = z.enum(['open', 'closing', 'closed'])
export type SessionStatus = z.infer<typeof SessionStatus>

export const SessionView = z.object({
  sessionId: z.string(),
  channel: z.string(),
  funder: z.string(),
  deposit: Amount,
  consumed: Amount,
  signed: Amount,
  status: SessionStatus,
  requests: z.number().int(),
  closeTx: z.string().nullable(),
  paid: Amount.nullable(),
  refunded: Amount.nullable(),
})
export type SessionView = z.infer<typeof SessionView>

/** POST /v1/sessions/:id/commitments */
export const CommitmentRequest = z.object({
  amount: Amount,
  signature: z.string().regex(/^[0-9a-f]{128}$/i, 'signature must be 64 bytes hex'),
})
export type CommitmentRequest = z.infer<typeof CommitmentRequest>

export const CommitmentResponse = z.object({ signed: Amount, consumed: Amount })
export type CommitmentResponse = z.infer<typeof CommitmentResponse>

/** POST /v1/sessions/:id/close */
export const CloseResponse = z.object({
  txHash: z.string().nullable(),
  paid: Amount,
  refunded: Amount,
})
export type CloseResponse = z.infer<typeof CloseResponse>

/** SSE `event: meter` payload */
export const MeterEvent = z.object({
  /** session cumulative consumed after the tokens delivered so far */
  u: Amount,
  /** session cumulative signed, as the gateway knows it */
  s: Amount,
  /** tokens of the current request so far */
  tokens: z.object({ prompt: z.number().int(), completion: z.number().int() }),
  final: z.boolean(),
  /** on the final event: why the response ended */
  finishReason: z.string().optional(),
})
export type MeterEvent = z.infer<typeof MeterEvent>

export const METER_SESSION_HEADER = 'x-meter-session'
export const METER_EVENT = 'meter'
export const FINISH_PAYMENT_REQUIRED = 'payment_required'
