import { useEffect, useRef, useState } from 'react'

/** Smallest of 1, 2, 5, 10, 20, 50… that is at least `min`. */
export function niceStep(min: number): number {
  let base = 1
  for (;;) {
    for (const m of [1, 2, 5]) if (m * base >= min) return m * base
    base *= 10
  }
}

export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width] as const
}
