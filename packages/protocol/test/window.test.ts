import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { admit, costOf, windowFor } from '../src'

describe('admit', () => {
  it('enforces window and deposit', () => {
    const l = { U: 0n, S: 0n, D: 1000n, W: 100n }
    expect(admit(l, 100n)).toEqual({ ok: true })
    expect(admit(l, 101n)).toEqual({ ok: false, reason: 'window' })
    expect(admit({ ...l, S: 950n }, 1001n)).toEqual({ ok: false, reason: 'deposit' })
  })

  // Property: any interleaving of token deliveries and (possibly absent) payments
  // never lets U - S exceed W or U exceed D when the gateway obeys admit().
  it('U - S <= W and U <= D under random streams and payments', () => {
    fc.assert(
      fc.property(
        fc.array(fc.oneof(fc.record({ t: fc.constant('tok' as const), n: fc.integer({ min: 1, max: 8 }) }), fc.record({ t: fc.constant('pay' as const), frac: fc.double({ min: 0, max: 1, noNaN: true }) })), { maxLength: 400 }),
        fc.integer({ min: 1, max: 512 }),
        fc.bigInt({ min: 1n, max: 100_000n }),
        fc.bigInt({ min: 1n, max: 10_000_000n }),
        (ops, wTokens, out1k, D) => {
          const W = windowFor(wTokens, out1k)
          let U = 0n
          let S = 0n
          let tokens = 0
          for (const op of ops) {
            if (op.t === 'tok') {
              const next = costOf(tokens + op.n, out1k)
              if (admit({ U, S, D, W }, next).ok) {
                tokens += op.n
                U = next
              }
            } else {
              // client signs some amount between S and U (it never signs above what it received)
              const target = S + BigInt(Math.floor(Number(U - S) * op.frac))
              if (target > S && target <= D) S = target
            }
            expect(U - S <= W).toBe(true)
            expect(U <= D).toBe(true)
            expect(S <= U).toBe(true)
          }
        },
      ),
    )
  })
})
