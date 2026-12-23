import { useRef, useState } from 'react'
import { motion, useAnimationFrame, useInView, useReducedMotion } from 'motion/react'
import { Switch } from '@/components/ui/switch'
import { Reveal } from '@/components/Reveal'
import { cn } from '@/lib/utils'

const TOTAL = 1000 // deposit, abstract units
const WIN = 140
const K = 28

/** Interactive model of the credit window: U races ahead, S catches up only while the client pays. */
export function CreditWindow() {
  const ref = useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { margin: '-20% 0px' })
  const reduced = useReducedMotion()
  const [paying, setPaying] = useState(true)
  const [st, setSt] = useState({ U: 180, S: 168 })
  const acc = useRef(0)

  const paused = st.U - st.S >= WIN
  useAnimationFrame((_, dt) => {
    if (!inView || reduced) return
    acc.current += dt
    if (acc.current < 40) return
    acc.current = 0
    setSt((p) => {
      let { U, S } = p
      if (U >= TOTAL - 4) return { U: 60, S: 60 }
      if (U - S < WIN) U += 2
      if (paying && (U % K === 0 || U - S > K + 6)) S = U
      return { U, S }
    })
  })

  const pct = (v: number) => (v / TOTAL) * 100

  return (
    <section id="window" className="border-t border-border">
      <div className="mx-auto max-w-6xl px-5 py-32 sm:px-8 sm:py-40">
        <div className="grid gap-12 lg:grid-cols-[0.8fr_1.2fr] lg:items-end">
          <Reveal>
            <p className="font-mono text-xs uppercase tracking-[0.16em] text-primary">The credit window</p>
            <h2 className="mt-5 font-display text-[clamp(2rem,4.2vw,3.4rem)] font-semibold leading-[1.02] tracking-[-0.03em]">
              Neither side can lose more than one window.
            </h2>
            <p className="mt-6 text-muted-foreground">
              The gateway never streams more than <span className="font-mono text-foreground">W</span> ahead of what
              you have signed. You never sign for more than you counted. Turn payments off and watch the stream stop.
            </p>
          </Reveal>

          <Reveal delay={0.1}>
            <div ref={ref} className="rounded-2xl border border-border bg-card/60 p-6 sm:p-8">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <label className="flex items-center gap-3 text-sm">
                  <Switch checked={paying} onCheckedChange={setPaying} label="Client signs commitments" />
                  <span>{paying ? 'Client is signing' : 'Client stopped signing'}</span>
                </label>
                <motion.span
                  key={paused ? 'p' : 's'}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  className={cn(
                    'rounded-full border px-3 py-1 font-mono text-xs',
                    paused ? 'border-danger/40 text-danger' : 'border-signed/40 text-signed',
                  )}
                >
                  {paused ? 'stream paused · window full' : 'streaming'}
                </motion.span>
              </div>

              {/* track */}
              <div className="relative mt-10 h-16">
                <div className="absolute inset-x-0 top-1/2 h-3 -translate-y-1/2 rounded-full bg-muted" />
                {/* consumed U */}
                <div
                  className="absolute left-0 top-1/2 h-3 w-full origin-left rounded-full bg-primary/80"
                  style={{ transform: `translateY(-50%) scaleX(${st.U / TOTAL})` }}
                />
                {/* signed S */}
                <div
                  className="absolute left-0 top-1/2 h-3 w-full origin-left rounded-full bg-signed"
                  style={{ transform: `translateY(-50%) scaleX(${st.S / TOTAL})` }}
                />
                {/* window bracket from S to S + W */}
                <div
                  className={cn('absolute top-0 h-full rounded-md border-x-2 border-dashed transition-colors', paused ? 'border-danger' : 'border-foreground/30')}
                  style={{ left: `${pct(st.S)}%`, width: `${pct(WIN)}%` }}
                >
                  <span className="absolute -top-6 left-1/2 -translate-x-1/2 font-mono text-[11px] text-muted-foreground">W</span>
                </div>
              </div>

              <dl className="mt-8 grid grid-cols-3 gap-4 font-mono text-xs">
                <div>
                  <dt className="flex items-center gap-2 text-muted-foreground"><span className="size-2 rounded-full bg-primary" />consumed U</dt>
                  <dd className="tabular mt-1 text-lg text-foreground">{st.U}</dd>
                </div>
                <div>
                  <dt className="flex items-center gap-2 text-muted-foreground"><span className="size-2 rounded-full bg-signed" />signed S</dt>
                  <dd className="tabular mt-1 text-lg text-foreground">{st.S}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">gateway exposure</dt>
                  <dd className={cn('tabular mt-1 text-lg', paused ? 'text-danger' : 'text-foreground')}>
                    {st.U - st.S} <span className="text-muted-foreground">/ {WIN}</span>
                  </dd>
                </div>
              </dl>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  )
}
