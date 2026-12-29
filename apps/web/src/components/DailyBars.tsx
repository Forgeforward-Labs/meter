import { useMemo, useState } from 'react'
import { cn, fmtUnits } from '@/lib/utils'

export interface DayPoint {
  /** UTC date, YYYY-MM-DD */
  day: string
  /** base units */
  amount: string
  tokens: number
  requests: number
}

const big = (s: string) => BigInt(s)

/** The last `n` UTC days, zero-filled, so gaps in usage show as gaps. */
function lastDays(points: DayPoint[], n: number): DayPoint[] {
  const map = new Map(points.map((d) => [d.day, d]))
  const now = new Date()
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const out: DayPoint[] = []
  for (let i = n - 1; i >= 0; i--) {
    const day = new Date(today - i * 86_400_000).toISOString().slice(0, 10)
    out.push(map.get(day) ?? { day, amount: '0', tokens: 0, requests: 0 })
  }
  return out
}

const label = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })

/**
 * Amount per day (in the gateway's asset) as bars. One series, so one hue and no legend; hover or focus a bar for
 * its numbers, and a table carries the same data for screen readers.
 */
export function DailyBars({ days: points, noun, n = 14, unit = 'XLM' }: { days: DayPoint[]; noun: string; n?: number; unit?: string }) {
  const days = useMemo(() => lastDays(points, n), [points, n])
  const max = days.reduce((m, d) => (big(d.amount) > m ? big(d.amount) : m), 0n)
  const total = days.reduce((s, d) => s + big(d.amount), 0n)
  const [hover, setHover] = useState<number | null>(null)
  const h = hover !== null ? days[hover] : null

  return (
    <div>
      <div className="mb-3 flex h-10 items-end justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] text-muted-foreground">{h ? label(h.day) : `last ${n} days`}</p>
          <p className="tabular font-mono text-sm">
            {h
              ? <>{fmtUnits(big(h.amount), 5)} {unit} · {h.tokens.toLocaleString()} tokens · {h.requests} request{h.requests === 1 ? '' : 's'}</>
              : <>{fmtUnits(total, 5)} {unit} {noun}</>}
          </p>
        </div>
        <p className="font-mono text-[10px] text-muted-foreground">max {fmtUnits(max, 5)} {unit} / day</p>
      </div>
      <div className="relative h-36 border-b border-border" onMouseLeave={() => setHover(null)}>
        <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-border/60" />
        <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-border/40" />
        <div className="absolute inset-0 flex items-end gap-[2px]">
          {days.map((d, i) => {
            const v = big(d.amount)
            const ratio = max > 0n ? Number((v * 1000n) / max) / 1000 : 0
            return (
              <button
                key={d.day}
                type="button"
                onMouseEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                aria-label={`${label(d.day)}: ${fmtUnits(v, 5)} ${unit}, ${d.tokens} tokens`}
                className="group relative flex h-full flex-1 items-end outline-none"
              >
                {hover === i && <span className="pointer-events-none absolute inset-0 rounded-sm bg-muted/60" />}
                <span
                  className={cn('relative block w-full rounded-t-[4px] transition-colors', v > 0n ? 'bg-primary/70 group-hover:bg-primary group-focus-visible:bg-primary' : 'bg-transparent')}
                  style={{ height: v > 0n ? `max(3px, ${ratio * 100}%)` : 0 }}
                />
              </button>
            )
          })}
        </div>
      </div>
      <div className="mt-1.5 flex justify-between font-mono text-[10px] text-muted-foreground">
        <span>{label(days[0]!.day)}</span>
        <span>today</span>
      </div>
      <table className="sr-only">
        <caption>{unit} {noun} per day, last {n} days</caption>
        <thead><tr><th>Day</th><th>{unit}</th><th>Tokens</th><th>Requests</th></tr></thead>
        <tbody>{days.map((d) => <tr key={d.day}><td>{d.day}</td><td>{fmtUnits(big(d.amount), 7)}</td><td>{d.tokens}</td><td>{d.requests}</td></tr>)}</tbody>
      </table>
    </div>
  )
}
