import type { Discovery, ModelPrice } from '@meter/protocol'
import { BudgetExceededError, PayeeNotAllowedError, PriceTooHighError } from './errors'

export interface GuardConfig {
  /** Most the client will ever sign in total, in base units. */
  budget: bigint
  /** Max price per 1k completion tokens. */
  maxPriceOut1k: bigint
  /** Max price per 1k prompt tokens (defaults to maxPriceOut1k). */
  maxPriceIn1k?: bigint
  /** Allowed gateway payee accounts. Empty = allow any (not recommended). */
  payees: readonly string[]
}

/** Spending guard: every check runs before any signature (SDK-4). */
export class Guard {
  readonly cfg: GuardConfig
  constructor(cfg: GuardConfig) {
    this.cfg = cfg
  }

  checkPayee(d: Discovery): void {
    if (this.cfg.payees.length > 0 && !this.cfg.payees.includes(d.payee)) throw new PayeeNotAllowedError(d.payee)
  }

  checkPrice(m: ModelPrice): void {
    const inP = BigInt(m.priceIn1k)
    const outP = BigInt(m.priceOut1k)
    const maxIn = this.cfg.maxPriceIn1k ?? this.cfg.maxPriceOut1k
    if (inP > maxIn) throw new PriceTooHighError(m.id, 'in', inP, maxIn)
    if (outP > this.cfg.maxPriceOut1k) throw new PriceTooHighError(m.id, 'out', outP, this.cfg.maxPriceOut1k)
  }

  checkSign(amount: bigint): void {
    if (amount > this.cfg.budget) throw new BudgetExceededError(amount, this.cfg.budget)
  }
}
