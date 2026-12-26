import { ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Reveal } from '@/components/Reveal'
import { cn } from '@/lib/utils'
import { Logo } from './Nav'

const STACK = [
  ['MPP channel mode', 'off-chain cumulative commitments'],
  ['one-way-channel contract', 'deposit, close, refund'],
  ['@stellar/mpp + mppx', 'commitment format and verification'],
  ['Soroban simulation', 'fee-free checks per commitment'],
  ['XLM SAC · USDC', 'any SEP-41 token'],
]

export function Stack() {
  return (
    <section id="stack" className="border-t border-border">
      <div className="mx-auto max-w-6xl px-5 py-24 sm:px-8">
        <Reveal>
          <p className="text-sm text-muted-foreground">Built on Stellar</p>
        </Reveal>
        <div className="mt-10 grid divide-y divide-border border-y border-border md:grid-cols-5 md:divide-x md:divide-y-0">
          {STACK.map(([name, what], i) => (
            <Reveal key={name} delay={i * 0.06}>
              <div className={cn('py-6 md:pr-5', i > 0 && 'md:pl-5')}>
                <p className="font-display text-lg font-semibold tracking-tight">{name}</p>
                <p className="mt-1 text-sm text-muted-foreground">{what}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  )
}

export function CTA() {
  return (
    <section className="border-t border-border">
      <div className="mx-auto max-w-6xl px-5 py-32 text-center sm:px-8">
        <Reveal>
          <h2 className="mx-auto max-w-4xl font-display text-[clamp(2.4rem,6vw,5rem)] font-semibold leading-[0.98] tracking-[-0.035em]">
            Two transactions,<br />however many tokens
          </h2>
        </Reveal>
        <Reveal delay={0.1}>
          <p className="mx-auto mt-6 max-w-lg text-muted-foreground">
            Open a channel, chat, switch payments off mid-answer, then settle. Everything in the console runs in your browser.
          </p>
          <div className="mt-10 flex justify-center gap-3">
            <Button href="#console" size="lg">
              Open the console <ArrowRight />
            </Button>
          </div>
        </Reveal>
      </div>
    </section>
  )
}

export function Footer() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-5 py-10 text-sm text-muted-foreground sm:px-8 md:flex-row md:items-center md:justify-between">
        <Logo className="text-foreground" />
        <p className="max-w-xl md:text-right">
          Built for Stellar Hacks: Full Orbit. Testnet only. The one-way-channel contract is experimental and unaudited,
          and the Stellar channel spec is still a draft.
        </p>
      </div>
    </footer>
  )
}
