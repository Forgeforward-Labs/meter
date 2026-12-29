import { motion, useReducedMotion } from 'motion/react'
import { ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SessionTape } from '@/components/SessionTape'

export function Hero() {
  const reduced = useReducedMotion()
  const enter = (delay: number) => ({
    initial: { opacity: 0, y: reduced ? 0 : 12 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0.5, delay, ease: [0.16, 1, 0.3, 1] as const },
  })
  return (
    <section id="top" className="flex min-h-[100svh] flex-col justify-center pb-12 pt-28">
      <div className="mx-auto w-full max-w-6xl px-5 sm:px-8">
        <motion.h1
          {...enter(0)}
          className="font-display text-[clamp(2.5rem,7vw,5.5rem)] font-semibold leading-[0.98] tracking-[-0.03em]"
        >
          Pay for every token.
          <br />
          Settle once.
        </motion.h1>
        <motion.div {...enter(0.06)} className="mt-8 flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
          <p className="max-w-xl text-lg leading-7 text-muted-foreground">
            Meter is an OpenAI-compatible gateway that bills LLM inference per token over Stellar payment
            channels. Deposit once, stream tokens against it, and close with a single transaction.
          </p>
          <div className="flex shrink-0 flex-wrap gap-3">
            <Button href="#tour" size="lg">
              Try it in 60 seconds
              <ArrowRight />
            </Button>
            <Button href="#console" size="lg" variant="outline">Open the console</Button>
          </div>
        </motion.div>
        <motion.div {...enter(0.12)} className="mt-12">
          <SessionTape />
        </motion.div>
      </div>
    </section>
  )
}
