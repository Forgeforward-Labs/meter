/**
 * Credit-window rules shared by gateway and tests.
 * U = consumed, S = signed, D = deposit, W = window (base units).
 */

export interface Ledger {
  U: bigint
  S: bigint
  D: bigint
  W: bigint
}

export type Admit = { ok: true } | { ok: false; reason: 'window' | 'deposit' }

/** May the gateway deliver work that raises U to `nextU`? */
export function admit(l: Ledger, nextU: bigint): Admit {
  if (nextU > l.D) return { ok: false, reason: 'deposit' }
  if (nextU - l.S > l.W) return { ok: false, reason: 'window' }
  return { ok: true }
}

/** The credit window W in base units for `tokens` output tokens at `out1k`. */
export function windowFor(tokens: number, out1k: bigint): bigint {
  return (BigInt(tokens) * out1k + 999n) / 1000n
}
