import { ArrowUpRight } from 'lucide-react'
import { Reveal } from '@/components/Reveal'

const TX = 'https://stellar.expert/explorer/testnet/tx/'

const ITEMS: { k: string; title: string; body: string; link?: { href: string; label: string } }[] = [
  {
    k: 'Over-reporting',
    title: 'A lying gateway is refused',
    body: 'The SDK counts every token it receives. If the gateway claims more than 2% or 8 tokens over that count, the client signs nothing, ends the stream and closes. The gateway is paid only what was signed before the lie.',
    link: { href: `${TX}019f1e1c47bf99e62b77a08a779d1ed4aeb6603c6b4104b93ea2950d92aba496`, label: 'A refused over-report, closed on testnet' },
  },
  {
    k: 'Crashes',
    title: 'A crash costs the agent nothing',
    body: 'Every commitment is written to disk before the gateway acknowledges it. We kill the gateway with SIGKILL mid-answer on testnet; it restarts at the same signed amount, the session carries on, and the close pays exactly what was signed.',
    link: { href: `${TX}d57af480860d2aa2a785815772f894ff5c6a8a7d03266328e3b6fa2ab0c87d4c`, label: 'Close after the crash' },
  },
  {
    k: 'Refunds',
    title: 'Unused deposit comes back',
    body: 'The client signs a commitment for zero when it opens, so even a channel that never streams a token closes on-chain and returns the whole deposit. Otherwise the close pays S and refunds D − S.',
  },
  {
    k: 'On testnet',
    title: 'Checked on-chain, end to end',
    body: 'One script deploys real channels, streams metered answers through the official OpenAI SDK, runs the dishonest gateway and closes, then checks every balance on Stellar.',
    link: { href: `${TX}ae62795c07ba285369229e849e10073a0f74de05d29973483be885178ab92496`, label: 'A close and refund' },
  },
]

export function Guarantees() {
  return (
    <section id="trust" className="border-t border-border">
      <div className="mx-auto max-w-6xl px-5 py-24 sm:px-8 sm:py-28">
        <Reveal>
          <p className="text-sm text-muted-foreground">Guarantees</p>
          <h2 className="mt-5 max-w-3xl font-display text-[clamp(2rem,4.2vw,3.4rem)] font-semibold leading-[1.02] tracking-[-0.03em]">
            You don&apos;t have to trust the gateway.
          </h2>
        </Reveal>
        <div className="mt-14 grid gap-x-10 gap-y-12 md:grid-cols-2">
          {ITEMS.map((it, i) => (
            <Reveal key={it.k} delay={(i % 2) * 0.08}>
              <div className="border-t border-border pt-6">
                <p className="font-mono text-xs text-muted-foreground">0{i + 1} {it.k}</p>
                <h3 className="mt-3 font-display text-2xl font-semibold tracking-tight">{it.title}</h3>
                <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">{it.body}</p>
                {it.link && (
                  <a
                    href={it.link.href}
                    {...(it.link.href.startsWith('http') ? { target: '_blank', rel: 'noreferrer' } : {})}
                    className="mt-4 inline-flex items-center gap-1 text-sm text-foreground underline-offset-4 hover:underline"
                  >
                    {it.link.label}
                    <ArrowUpRight className="size-3.5" />
                  </a>
                )}
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  )
}
