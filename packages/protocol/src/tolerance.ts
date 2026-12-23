/**
 * The client signs only if the gateway's claimed token count is within
 * tolerance of its own count: 2% or 8 tokens, whichever is larger.
 */
export const TOLERANCE_PCT = 2
export const TOLERANCE_MIN_TOKENS = 8

export function allowedSlack(counted: number): number {
  return Math.max(TOLERANCE_MIN_TOKENS, Math.ceil((counted * TOLERANCE_PCT) / 100))
}

/** True when `claimed` does not exceed `counted` by more than the slack. Under-reporting is always fine. */
export function withinTolerance(claimed: number, counted: number): boolean {
  return claimed <= counted + allowedSlack(counted)
}
