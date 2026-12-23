import { useRef, type PointerEvent, type ReactNode } from 'react'
import { Bot, Server } from 'lucide-react'
import { Reveal } from '@/components/Reveal'

function Spotlight({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const r = ref.current!.getBoundingClientRect()
    ref.current!.style.setProperty('--x', `${e.clientX - r.left}px`)
    ref.current!.style.setProperty('--y', `${e.clientY - r.top}px`)
  }
  return (
    <div
      ref={ref}
      onPointerMove={move}
      className="group relative h-full overflow-hidden rounded-2xl border border-border bg-card/50 p-8"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-500 group-hover:opacity-100"
        style={{ background: 'radial-gradient(420px circle at var(--x) var(--y), rgba(255,210,63,0.09), transparent 60%)' }}
      />
      <div className="relative">{children}</div>
    </div>
  )
}

const CARDS = [
  {
    icon: Bot,
    who: 'For agent builders',
    title: 'Models without keys or cards',
    points: [
      'Fund one channel, call any model the gateway lists',
      'Hard budget, max price and payee allowlist in the SDK',
      'Pay for the tokens you received, even if you stop early',
      'Unused deposit returns when you close',
    ],
  },
  {
    icon: Server,
    who: 'For model providers',
    title: 'Get paid per token, settle once',
    points: [
      'Exposure capped at one credit window per session',
      'Commitments verified by simulation, no fee per payment',
      'One settlement transaction however much you sell',
      'Machine-readable price list for agents to discover',
    ],
  },
]

export function Audience() {
  return (
    <section className="border-t border-border">
      <div className="mx-auto max-w-6xl px-5 py-32 sm:px-8 sm:py-40">
        <div className="grid gap-5 md:grid-cols-2">
          {CARDS.map((c, i) => (
            <Reveal key={c.who} delay={i * 0.1} className="h-full">
              <Spotlight>
                <c.icon className="size-6 text-primary" strokeWidth={1.6} />
                <p className="mt-6 font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground">{c.who}</p>
                <h3 className="mt-2 font-display text-3xl font-semibold tracking-tight">{c.title}</h3>
                <ul className="mt-6 space-y-3 text-[15px] text-muted-foreground">
                  {c.points.map((p) => (
                    <li key={p} className="flex gap-3">
                      <span className="mt-2.5 h-px w-3 shrink-0 bg-primary" />
                      {p}
                    </li>
                  ))}
                </ul>
              </Spotlight>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  )
}
