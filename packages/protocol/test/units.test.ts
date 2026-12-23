import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { costOf, fromBaseUnits, requestCost, toBaseUnits } from '../src'

describe('costOf', () => {
  it('rounds up', () => {
    expect(costOf(0, 20_000n)).toBe(0n)
    expect(costOf(1, 20_000n)).toBe(20n)
    expect(costOf(1, 1n)).toBe(1n)
    expect(costOf(1000, 1n)).toBe(1n)
    expect(costOf(1001, 1n)).toBe(2n)
  })
  it('is monotonic and never under-charges', () => {
    fc.assert(
      fc.property(fc.nat(1_000_000), fc.bigInt({ min: 0n, max: 10n ** 12n }), (t, p) => {
        const c = costOf(t, p)
        expect(c * 1000n >= BigInt(t) * p).toBe(true)
        expect(c * 1000n < BigInt(t) * p + 1000n).toBe(true)
        expect(costOf(t + 1, p) >= c).toBe(true)
      }),
    )
  })
  it('rejects negatives', () => {
    expect(() => costOf(-1, 1n)).toThrow()
  })
})

describe('requestCost', () => {
  it('rounds prompt and completion separately', () => {
    expect(requestCost({ in1k: 5_000n, out1k: 20_000n }, 42, 96)).toBe(210n + 1920n)
  })
})

describe('base units', () => {
  it('round-trips', () => {
    expect(toBaseUnits('1')).toBe(10_000_000n)
    expect(toBaseUnits('0.0005')).toBe(5_000n)
    expect(fromBaseUnits(5_000n)).toBe('0.0005')
    expect(fromBaseUnits(10_000_000n)).toBe('1')
    expect(() => toBaseUnits('0.00000001')).toThrow()
    expect(() => toBaseUnits('1e3')).toThrow()
  })
})
