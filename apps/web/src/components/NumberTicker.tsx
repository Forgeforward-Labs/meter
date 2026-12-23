import { useEffect, useRef } from 'react'
import { animate, useInView, useReducedMotion } from 'motion/react'

/** Counts up to `value` when scrolled into view (transform-free: writes textContent only). */
export function NumberTicker({
  value,
  format = (n) => Math.round(n).toLocaleString('en-US'),
  duration = 1.6,
  className,
}: {
  value: number
  format?: (n: number) => string
  duration?: number
  className?: string
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const inView = useInView(ref, { once: true, margin: '-15% 0px' })
  const reduced = useReducedMotion()

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (reduced) { el.textContent = format(value); return }
    if (!inView) { el.textContent = format(0); return }
    const controls = animate(0, value, {
      duration,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (v) => { el.textContent = format(v) },
    })
    return () => controls.stop()
  }, [inView, value, duration, format, reduced])

  return <span ref={ref} className={className} />
}
