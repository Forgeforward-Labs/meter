/**
 * One answer's bill, worked out the way the gateway charges it: the prompt and the
 * completion are each priced per 1,000 tokens and rounded up to a whole base unit
 * (`costOf` in @meter/protocol). Shown next to what the client counted itself, so a
 * viewer can check every number. All amounts are bigint base units.
 */
import { costOf, withinTolerance } from '@meter/protocol'

export interface BillInput {
  /** prices when the answer was asked, base units per 1,000 tokens */
  in1k: bigint
  out1k: bigint
  /** the gateway's figures, from its latest meter event for this answer */
  gwPrompt: number
  gwCompletion: number
  /** what the gateway's running total rose by over this answer */
  gwCharged: bigint
  /** the client's own counts */
  ownPrompt: number
  ownCompletion: number
}

export interface BillLine {
  tokens: number
  own: number
  price1k: bigint
  /** tokens × price / 1000 before rounding, as a decimal string of base units */
  exact: string
  cost: bigint
}

/** What the console stores per answer; the client's own counts are on the message. */
export type GatewayBilling = Omit<BillInput, 'ownPrompt' | 'ownCompletion'>

export interface Bill {
  prompt: BillLine
  completion: BillLine
  /** prompt.cost + completion.cost: what the gateway's prices give for its own counts */
  total: bigint
  /** what rounding up added, in base units (under 2) */
  roundedUp: string
  /** what the gateway actually charged; equals `total` for an honest gateway */
  charged: bigint
  /** the same bill on the client's own counts */
  ownTotal: bigint
  verdict: 'match' | 'within' | 'over'
}

/** n / 1000 as a decimal string, exactly (n is a whole number). */
function per1000(n: bigint): string {
  const whole = n / 1000n
  const frac = (n % 1000n).toString().padStart(3, '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : whole.toString()
}

function line(tokens: number, own: number, price1k: bigint): BillLine {
  return { tokens, own, price1k, exact: per1000(BigInt(tokens) * price1k), cost: costOf(tokens, price1k) }
}

export function bill(b: BillInput): Bill {
  const prompt = line(b.gwPrompt, b.ownPrompt, b.in1k)
  const completion = line(b.gwCompletion, b.ownCompletion, b.out1k)
  const total = prompt.cost + completion.cost
  const exactMilli = BigInt(b.gwPrompt) * b.in1k + BigInt(b.gwCompletion) * b.out1k
  const roundedUp = per1000(total * 1000n - exactMilli)
  const ownTotal = costOf(b.ownPrompt, b.in1k) + costOf(b.ownCompletion, b.out1k)
  const same = b.gwPrompt === b.ownPrompt && b.gwCompletion === b.ownCompletion
  const ok = withinTolerance(b.gwPrompt, b.ownPrompt) && withinTolerance(b.gwCompletion, b.ownCompletion)
  return { prompt, completion, total, roundedUp, charged: b.gwCharged, ownTotal, verdict: same ? 'match' : ok ? 'within' : 'over' }
}
