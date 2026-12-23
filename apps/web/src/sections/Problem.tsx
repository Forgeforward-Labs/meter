import { motion } from 'motion/react'
import { NumberTicker } from '@/components/NumberTicker'
import { Reveal } from '@/components/Reveal'

export function Problem() {
  return (
    <section className="relative mx-auto max-w-6xl px-5 py-32 sm:px-8 sm:py-40">
      <Reveal>
        <p className="font-mono text-xs uppercase tracking-[0.16em] text-primary">The problem</p>
        <h2 className="mt-5 max-w-4xl font-display text-[clamp(2rem,4.6vw,3.75rem)] font-semibold leading-[1.02] tracking-[-0.03em]">
          A model streams 50 tokens a second. Paying on-chain for each one would need a transaction every{' '}
          <span className="text-primary">20&nbsp;ms</span>.
        </h2>
      </Reveal>

      <div className="mt-20 grid gap-10 md:grid-cols-2">
        <Reveal>
          <div className="rounded-lg border border-border p-7">
            <p className="text-sm text-muted-foreground">Settling every token on-chain, one minute of output</p>
            <div className="mt-4 font-display text-6xl font-semibold tabular tracking-tight text-danger">
              <NumberTicker value={3000} />
            </div>
            <p className="mt-1 font-mono text-xs text-muted-foreground">transactions</p>
            <div className="mt-6 h-2 overflow-hidden rounded-full bg-muted">
              <motion.div
                className="h-full origin-left rounded-full bg-danger"
                initial={{ scaleX: 0 }}
                whileInView={{ scaleX: 1 }}
                viewport={{ once: true }}
                transition={{ duration: 1.6, ease: [0.16, 1, 0.3, 1] }}
              />
            </div>
          </div>
        </Reveal>
        <Reveal delay={0.12}>
          <div className="rounded-lg border border-primary/30 bg-primary/[0.03] p-7">
            <p className="text-sm text-muted-foreground">Meter, any number of tokens, one session</p>
            <div className="mt-4 font-display text-6xl font-semibold tabular tracking-tight text-primary">
              <NumberTicker value={2} duration={0.8} />
            </div>
            <p className="mt-1 font-mono text-xs text-muted-foreground">transactions: open and close</p>
            <div className="mt-6 h-2 overflow-hidden rounded-full bg-muted">
              <motion.div
                className="h-full origin-left rounded-full bg-primary"
                initial={{ scaleX: 0 }}
                whileInView={{ scaleX: 2 / 3000 + 0.004 }}
                viewport={{ once: true }}
                transition={{ duration: 1.2, ease: [0.16, 1, 0.3, 1] }}
              />
            </div>
          </div>
        </Reveal>
      </div>
      <Reveal delay={0.1}>
        <p className="mt-10 max-w-2xl text-muted-foreground">
          Pay-per-request protocols can't price a stream fairly, and API keys tie every agent to a billing account and
          a card. Meter keeps per-token pricing and moves every payment off-chain until the session ends.
        </p>
      </Reveal>
    </section>
  )
}
