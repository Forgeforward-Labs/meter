import type { ErrorCode } from '@meter/protocol'

export class MeterClientError extends Error {
  constructor(message: string) {
    super(message)
    this.name = new.target.name
  }
}

/** Signing this amount would exceed the total budget. */
export class BudgetExceededError extends MeterClientError {
  constructor(readonly amount: bigint, readonly budget: bigint) {
    super(`signing ${amount} would exceed budget ${budget}`)
  }
}

/** The model's price is above the guard's maximum. */
export class PriceTooHighError extends MeterClientError {
  constructor(readonly model: string, readonly kind: 'in' | 'out', readonly price: bigint, readonly max: bigint) {
    super(`${model} ${kind} price ${price}/1k exceeds max ${max}/1k`)
  }
}

/** The gateway's payee is not on the allowlist. */
export class PayeeNotAllowedError extends MeterClientError {
  constructor(readonly payee: string) {
    super(`payee ${payee} is not in the allowlist`)
  }
}

/** The gateway claimed more tokens or more cost than the client counted. The session is closed. */
export class OverReportError extends MeterClientError {
  constructor(readonly claimed: { tokens: number; u: bigint }, readonly counted: { tokens: number; u: bigint }) {
    super(`gateway over-reported: claimed ${claimed.tokens} tokens / ${claimed.u}, counted ${counted.tokens} / ${counted.u}`)
  }
}

/** The deposit cannot cover the next request. */
export class DepositExhaustedError extends MeterClientError {}

/** A Meter API error returned by the gateway. */
export class GatewayError extends MeterClientError {
  constructor(readonly code: ErrorCode | string, message: string, readonly status: number) {
    super(`${code}: ${message}`)
  }
}
