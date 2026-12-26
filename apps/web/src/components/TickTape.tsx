import { useMemo } from 'react'

const RAIL = 8 // room under the ticks for the signed line and its notches

/**
 * Meter's tick scale: yellow ticks are metered units (U), the mint line under
 * them is what has been signed (S), with a notch per commitment.
 */
export function TickTape({ width, height, total, step, consumed, signed, notchEvery }: {
  width: number
  height: number
  /** units across the full width */
  total: number
  /** units per tick */
  step: number
  consumed: number
  signed: number
  /** units between commitment notches; omit for none */
  notchEvery?: number
}) {
  const count = Math.max(1, Math.ceil(total / step))
  const filled = Math.min(count, Math.ceil(consumed / step))
  const base = height - RAIL
  const [on, off] = useMemo(() => {
    const ticks = (from: number, to: number) => {
      let d = ''
      for (let i = from; i < to; i++) {
        // every tenth tick is full height, like a ruler
        d += `M${(((i + 0.5) * width) / count).toFixed(1)} ${i % 10 === 0 ? 0 : base * 0.3}V${base - 4}`
      }
      return d
    }
    return [ticks(0, filled), ticks(filled, count)]
  }, [width, count, filled, base])

  const x = (units: number) => (Math.min(units, total) / total) * width
  let notches = ''
  if (notchEvery) for (let u = notchEvery; u <= signed; u += notchEvery) notches += `M${x(u).toFixed(1)} ${base}V${height}`

  return (
    <svg width={width} height={height} className="block" aria-hidden>
      <path d={off} stroke="var(--foreground)" strokeOpacity={0.14} strokeWidth={1.5} />
      <path d={on} stroke="var(--primary)" strokeWidth={1.5} />
      <path d={`M0 ${base + 1}H${x(signed).toFixed(1)}`} stroke="var(--signed)" strokeWidth={2} />
      <path d={notches} stroke="var(--signed)" strokeWidth={2} />
    </svg>
  )
}
