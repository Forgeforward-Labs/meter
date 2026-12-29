export const ERROR_STATUS = {
  channel_mismatch: 400,
  deposit_too_low: 400,
  session_not_found: 404,
  commitment_invalid: 400,
  commitment_not_increasing: 409,
  commitment_exceeds_deposit: 400,
  payment_required: 402,
  session_closing: 409,
  bad_request: 400,
  rate_limited: 429,
  upstream_error: 502,
  model_not_found: 404,
  settlement_failed: 502,
  unauthorized: 401,
  forbidden: 403,
  /** an accepted asset with no fresh exchange rate: try again shortly, or pay in another */
  asset_unavailable: 503,
} as const

export type ErrorCode = keyof typeof ERROR_STATUS

export interface ErrorBody {
  error: { code: ErrorCode; message: string }
  /** Present on payment_required: the cumulative amount the client must sign. */
  required?: string
}

export class MeterError extends Error {
  readonly code: ErrorCode
  readonly status: number
  readonly required?: bigint
  /** On rate_limited: seconds to wait before retrying, sent as the Retry-After header. */
  readonly retryAfter?: number
  constructor(code: ErrorCode, message: string, opts?: { required?: bigint; retryAfter?: number }) {
    super(message)
    this.name = 'MeterError'
    this.code = code
    this.status = ERROR_STATUS[code]
    if (opts?.required !== undefined) this.required = opts.required
    if (opts?.retryAfter !== undefined) this.retryAfter = opts.retryAfter
  }
  toBody(): ErrorBody {
    const body: ErrorBody = { error: { code: this.code, message: this.message } }
    if (this.required !== undefined) body.required = this.required.toString()
    return body
  }
}
