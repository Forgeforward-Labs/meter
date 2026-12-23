/**
 * Money math. Every amount is a bigint in the token's base units
 * (7 decimals for Stellar assets). No floats anywhere on the money path.
 */

export const DECIMALS = 7
export const ONE = 10n ** BigInt(DECIMALS)

/** Cost of `tokens` at `pricePer1k` base units per 1000 tokens, rounded up. */
export function costOf(tokens: number | bigint, pricePer1k: bigint): bigint {
  const t = BigInt(tokens)
  if (t < 0n) throw new RangeError('tokens must be >= 0')
  if (pricePer1k < 0n) throw new RangeError('price must be >= 0')
  const num = t * pricePer1k
  return num === 0n ? 0n : (num + 999n) / 1000n
}

export interface Price {
  /** base units per 1000 prompt tokens */
  in1k: bigint
  /** base units per 1000 completion tokens */
  out1k: bigint
}

/** Cost of one request so far. Prompt and completion are rounded separately, once each. */
export function requestCost(price: Price, promptTokens: number, completionTokens: number): bigint {
  return costOf(promptTokens, price.in1k) + costOf(completionTokens, price.out1k)
}

/** Parse a decimal string like "12.5" into base units. Rejects more than DECIMALS fraction digits. */
export function toBaseUnits(amount: string): bigint {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(amount.trim())
  if (!m) throw new RangeError(`invalid amount: ${amount}`)
  const whole = m[1] ?? '0'
  const frac = m[2] ?? ''
  if (frac.length > DECIMALS) throw new RangeError(`too many decimals: ${amount}`)
  return BigInt(whole) * ONE + BigInt(frac.padEnd(DECIMALS, '0') || '0')
}

/** Format base units as a decimal string, trimming trailing zeros. */
export function fromBaseUnits(units: bigint): string {
  const neg = units < 0n
  const abs = neg ? -units : units
  const whole = abs / ONE
  const frac = (abs % ONE).toString().padStart(DECIMALS, '0').replace(/0+$/, '')
  return `${neg ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`
}

/** Parse a bigint sent over the wire as a decimal string. */
export function parseAmount(s: string): bigint {
  if (!/^\d+$/.test(s)) throw new RangeError(`invalid amount: ${s}`)
  return BigInt(s)
}
