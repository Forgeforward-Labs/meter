import { Bot, Server } from 'lucide-react'
import { Reveal } from '@/components/Reveal'

const CARDS = [
  {
    icon: Bot,
    who: 'For agent builders',
    title: 'Models without keys or cards',
    points: [
      'Fund one channel, call any model the gateway lists: Ollama, OpenRouter or Claude',
      'Hard budget, max price and payee allowlist in the SDK',
      'Pay for the tokens you received, even if you stop early',
      'Unused deposit returns when you close, in full if you never asked anything',
      'A dashboard of your spend and channels, signed in with your wallet',
    ],
  },
  {
    icon: Server,
    who: 'For model providers',
    title: 'Get paid per token, settle once',
    points: [
      'Exposure capped at one credit window per session',
      'Commitments checked off-chain, no fee per payment',
      'One settlement transaction however much you sell',
      'Machine-readable price list for agents to discover',
      'Operator dashboard: revenue, sessions, prices and a pause switch per model',
    ],
  },
]

export function Audience() {
  return (
    <section className="border-t border-border">
      <div className="mx-auto max-w-6xl px-5 py-24 sm:px-8 sm:py-28">
        <div className="grid gap-6 md:grid-cols-2">
          {CARDS.map((c, i) => (
            <Reveal key={c.who} delay={i * 0.1} className="h-full">
              <div className="h-full rounded-2xl border border-border bg-card p-6 sm:p-8">
                <c.icon className="size-[18px] text-muted-foreground" strokeWidth={1.5} />
                <p className="mt-6 text-sm text-muted-foreground">{c.who}</p>
                <h3 className="mt-2 font-display text-3xl font-semibold tracking-tight">{c.title}</h3>
                <ul className="mt-6 space-y-3 text-[15px] text-muted-foreground">
                  {c.points.map((p) => (
                    <li key={p} className="flex gap-3">
                      <span className="mt-2.5 h-px w-3 shrink-0 bg-muted-foreground/60" />
                      {p}
                    </li>
                  ))}
                </ul>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  )
}
