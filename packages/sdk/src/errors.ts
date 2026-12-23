import type { ErrorCode } from '@meter/protocol'

// Fields are declared explicitly (no constructor parameter properties) so the SDK
// also compiles under `erasableSyntaxOnly` in browser builds.

export class MeterClientError extends Error {
  constructor(message: string) {
    super(message)
    this.name = new.target.name
  }
}

/** Signing this amount would exceed the total budget. */
export class BudgetExceededError extends MeterClientError {
  readonly amount: bigint
  readonly budget: bigint
  constructor(amount: bigint, budget: bigint) {
    super(`signing ${amount} would exceed budget ${budget}`)
    this.amount = amount
    this.budget = budget
  }
}

/** The model's price is above the guard's maximum. */
export class PriceTooHighError extends MeterClientError {
  readonly model: string
  readonly kind: 'in' | 'out'
  readonly price: bigint
  readonly max: bigint
  constructor(model: string, kind: 'in' | 'out', price: bigint, max: bigint) {
    super(`${model} ${kind} price ${price}/1k exceeds max ${max}/1k`)
    this.model = model
    this.kind = kind
    this.price = price
    this.max = max
  }
}

/** The gateway's payee is not on the allowlist. */
export class PayeeNotAllowedError extends MeterClientError {
  readonly payee: string
  constructor(payee: string) {
    super(`payee ${payee} is not in the allowlist`)
    this.payee = payee
  }
}

/** The gateway claimed more tokens or more cost than the client counted. The session is closed. */
export class OverReportError extends MeterClientError {
  readonly claimed: { tokens: number; u: bigint }
  readonly counted: { tokens: number; u: bigint }
  constructor(claimed: { tokens: number; u: bigint }, counted: { tokens: number; u: bigint }) {
    super(`gateway over-reported: claimed ${claimed.tokens} tokens / ${claimed.u}, counted ${counted.tokens} / ${counted.u}`)
    this.claimed = claimed
    this.counted = counted
  }
}

/** The deposit cannot cover the next request. */
export class DepositExhaustedError extends MeterClientError {}

/** A Meter API error returned by the gateway. */
export class GatewayError extends MeterClientError {
  readonly code: ErrorCode | string
  readonly status: number
  constructor(code: ErrorCode | string, message: string, status: number) {
    super(`${code}: ${message}`)
    this.code = code
    this.status = status
  }
}
