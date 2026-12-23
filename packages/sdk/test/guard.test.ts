import { describe, expect, it } from 'vitest'
import { BudgetExceededError, Guard, PayeeNotAllowedError, PriceTooHighError } from '../src'
import type { Discovery } from '@meter/protocol'

const d = { payee: 'GPAYEE' } as Discovery

describe('Guard', () => {
  const g = new Guard({ budget: 1000n, maxPriceOut1k: 20_000n, maxPriceIn1k: 5_000n, payees: ['GPAYEE'] })
  it('checks payee', () => {
    expect(() => g.checkPayee(d)).not.toThrow()
    expect(() => g.checkPayee({ ...d, payee: 'GEVIL' })).toThrow(PayeeNotAllowedError)
    expect(() => new Guard({ budget: 1n, maxPriceOut1k: 1n, payees: [] }).checkPayee({ ...d, payee: 'GANY' })).not.toThrow()
  })
  it('checks prices', () => {
    expect(() => g.checkPrice({ id: 'm', priceIn1k: '5000', priceOut1k: '20000' })).not.toThrow()
    expect(() => g.checkPrice({ id: 'm', priceIn1k: '5001', priceOut1k: '20000' })).toThrow(PriceTooHighError)
    expect(() => g.checkPrice({ id: 'm', priceIn1k: '5000', priceOut1k: '20001' })).toThrow(PriceTooHighError)
  })
  it('checks budget', () => {
    expect(() => g.checkSign(1000n)).not.toThrow()
    expect(() => g.checkSign(1001n)).toThrow(BudgetExceededError)
  })
})
