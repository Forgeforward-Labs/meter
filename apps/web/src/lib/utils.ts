import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** Stellar assets use 7 decimal places. All money in the UI is integer base units. */
export const DECIMALS = 7
export function randomHex(len: number) {
  const bytes = new Uint8Array(Math.ceil(len / 2))
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, len)
}

export function short(s: string, head = 6, tail = 4) {
  return s.length <= head + tail + 1 ? s : `${s.slice(0, head)}…${s.slice(-tail)}`
}

/** Format bigint base units with a fixed number of decimals (no floats on the money path). */
export function fmtUnits(units: bigint, digits = 4): string {
  const neg = units < 0n
  const abs = neg ? -units : units
  const scale = 10n ** BigInt(DECIMALS - digits)
  const rounded = digits >= DECIMALS ? abs : (abs + scale / 2n) / scale
  const d = BigInt(Math.min(digits, DECIMALS))
  const whole = rounded / 10n ** d
  const frac = (rounded % 10n ** d).toString().padStart(Number(d), '0')
  return `${neg ? '-' : ''}${whole}${digits > 0 ? `.${frac}` : ''}`
}
