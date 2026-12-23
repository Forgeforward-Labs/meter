import { lazy, Suspense, useRef, useState } from 'react'
import { motion, useAnimationFrame, useReducedMotion } from 'motion/react'
import { ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { RiseText } from '@/components/Reveal'

const HeroScene = lazy(() => import('@/components/HeroScene'))

/** A looping, self-contained meter so the hero shows the product working. */
function LiveMeter() {
  const reduced = useReducedMotion()
  const [m, setM] = useState({ tokens: 0, U: 0, S: 0 })
  const acc = useRef(0)
  useAnimationFrame((_, dt) => {
    if (reduced) return
    acc.current += dt
    if (acc.current < 28) return
    acc.current = 0
    setM((p) => {
      if (p.tokens >= 2400) return { tokens: 0, U: 0, S: 0 }
      const tokens = p.tokens + 1
      const U = Math.ceil((tokens * 20000) / 1000)
      const S = tokens % 32 === 0 ? U : p.S
      return { tokens, U, S }
    })
  })
  const shown = reduced ? { tokens: 1280, U: 25600, S: 25600 } : m
  const fill = Math.min(1, (shown.U - shown.S) / 5120)

  return (
    <motion.div
      initial={{ opacity: 0, y: 30, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 1, delay: 0.9, ease: [0.16, 1, 0.3, 1] }}
      className="w-full max-w-[340px] rounded-2xl border border-border bg-card/70 p-5 shadow-[0_30px_80px_-30px_rgba(0,0,0,0.8)] backdrop-blur-xl"
      aria-label="Example metered session"
    >
      <div className="flex items-center justify-between">
        <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">Live session</span>
        <span className="flex items-center gap-1.5 font-mono text-[11px] text-signed">
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-signed opacity-60" />
            <span className="relative inline-flex size-2 rounded-full bg-signed" />
          </span>
          streaming
        </span>
      </div>
      <div className="mt-4 font-display text-4xl font-semibold tabular tracking-tight">
        {shown.tokens.toLocaleString('en-US')}
        <span className="ml-2 font-sans text-sm font-normal text-muted-foreground">tokens</span>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-3 font-mono text-xs">
        <div>
          <dt className="text-muted-foreground">consumed U</dt>
          <dd className="tabular mt-0.5 text-primary">{(shown.U / 1e7).toFixed(5)} XLM</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">signed S</dt>
          <dd className="tabular mt-0.5 text-signed">{(shown.S / 1e7).toFixed(5)} XLM</dd>
        </div>
      </dl>
      <div className="mt-4">
        <div className="flex justify-between font-mono text-[10px] text-muted-foreground">
          <span>unpaid U − S</span><span>window W</span>
        </div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full origin-left rounded-full bg-primary transition-transform duration-100" style={{ transform: `scaleX(${fill})` }} />
        </div>
      </div>
      <div className="mt-4 flex items-center justify-between border-t border-border pt-3 font-mono text-xs">
        <span className="text-muted-foreground">on-chain transactions</span>
        <span className="text-foreground">2</span>
      </div>
    </motion.div>
  )
}

export function Hero() {
  const reduced = !!useReducedMotion()
  return (
    <section id="top" className="relative isolate flex min-h-[100svh] items-end overflow-hidden pb-16 pt-32 sm:items-center sm:pb-0">
      <div className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(60%_50%_at_70%_45%,rgba(255,210,63,0.10),transparent_70%)]" />
      <Suspense fallback={null}>
        <div className="absolute inset-0 -z-10 opacity-60 sm:opacity-100 [mask-image:linear-gradient(to_bottom,black_70%,transparent)]">
          <HeroScene reduced={reduced} />
        </div>
      </Suspense>

      <div className="mx-auto grid w-full max-w-6xl gap-x-12 gap-y-9 px-5 sm:px-8 lg:grid-cols-[1.25fr_0.75fr] lg:items-end">
        <div className="lg:col-span-2">
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.3, duration: 0.8 }}>
            <Badge variant="primary">MPP payment channels · Stellar</Badge>
          </motion.div>
          <h1 className="mt-6 font-display text-[clamp(2.75rem,7.6vw,6.5rem)] font-semibold leading-[0.95] tracking-[-0.035em]">
            <RiseText text="Pay for every token." delay={0.35} />
            <br />
            <RiseText text="Settle once." delay={0.6} className="text-primary" />
          </h1>
        </div>
        <div>
          <motion.p
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.95, duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
            className="max-w-xl text-lg leading-relaxed text-muted-foreground"
          >
            Meter is an OpenAI-compatible gateway that bills LLM inference per token over Stellar payment
            channels. Deposit once, stream as much as you like, and close with a single transaction.
          </motion.p>
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 1.1, duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
            className="mt-9 flex flex-wrap gap-3"
          >
            <Button href="#console" size="lg" className="group">
              Try the console
              <ArrowRight className="transition-transform duration-300 group-hover:translate-x-0.5" />
            </Button>
            <Button href="#how" size="lg" variant="outline">How it works</Button>
          </motion.div>
        </div>
        <div className="flex lg:justify-end">
          <LiveMeter />
        </div>
      </div>
    </section>
  )
}
