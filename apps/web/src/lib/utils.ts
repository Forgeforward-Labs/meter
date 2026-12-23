import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** Stellar assets use 7 decimal places. All money in the UI is integer base units. */
export const DECIMALS = 7
export function fmtAmount(units: number, digits = 4) {
  return (units / 10 ** DECIMALS).toFixed(digits)
}

export function randomHex(len: number) {
  const bytes = new Uint8Array(Math.ceil(len / 2))
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, len)
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export function fakeStrKey(prefix: 'C' | 'G') {
  const bytes = new Uint8Array(55)
  crypto.getRandomValues(bytes)
  return prefix + Array.from(bytes, (b) => B32[b % 32]).join('')
}

export function short(s: string, head = 6, tail = 4) {
  return s.length <= head + tail + 1 ? s : `${s.slice(0, head)}…${s.slice(-tail)}`
}
