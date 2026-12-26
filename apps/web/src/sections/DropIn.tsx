import { motion, useReducedMotion } from 'motion/react'
import { Reveal } from '@/components/Reveal'
import { cn } from '@/lib/utils'
import { DEFAULT_GATEWAY_URL } from '@/lib/gateway'

type Line = { code: string; added?: boolean; changed?: boolean }
const LINES: Line[] = [
  { code: 'import OpenAI from "openai";' },
  { code: 'import { MeterClient, stellarChannelOpener } from "@meter/sdk";', added: true },
  { code: '' },
  { code: 'const meter = new MeterClient({', added: true },
  { code: `  gatewayUrl: "${DEFAULT_GATEWAY_URL}",`, added: true },
  { code: '  opener: stellarChannelOpener({ funder: wallet, network: "stellar:testnet" }),', added: true },
  { code: '  guard: { budget: 50_000_000n, maxPriceOut1k: 50_000n, payees: [PAYEE] },', added: true },
  { code: '});', added: true },
  { code: 'await meter.openSession({ deposit: 10_000_000n }); // 1 XLM, transaction 1', added: true },
  { code: '' },
  { code: 'const client = new OpenAI({' },
  { code: '  baseURL: meter.baseURL,', changed: true },
  { code: '  fetch: meter.fetch,', changed: true },
  { code: '  apiKey: "not-needed",', changed: true },
  { code: '});' },
  { code: 'const stream = await client.chat.completions.create({' },
  { code: '  model: "meter-chat-1", stream: true, messages,' },
  { code: '});' },
  { code: '' },
  { code: 'await meter.closeSession(); // transaction 2: pay S, refund the rest', added: true },
]

export function DropIn() {
  const reduced = useReducedMotion()
  return (
    <section id="dropin" className="border-t border-border">
      <div className="mx-auto grid max-w-6xl gap-12 px-5 py-24 sm:px-8 sm:py-28 lg:grid-cols-[0.85fr_1.15fr] lg:items-center">
        <Reveal>
          <p className="text-sm text-muted-foreground">Drop-in</p>
          <h2 className="mt-5 font-display text-[clamp(2rem,4.2vw,3.4rem)] font-semibold leading-[1.02] tracking-[-0.03em]">
            Your OpenAI code.<br />No API key.
          </h2>
          <p className="mt-6 text-muted-foreground">
            Open a session, then hand the OpenAI SDK Meter&apos;s base URL and fetch. Every chat call is metered and paid
            from the channel; nothing else changes. The guard checks the budget, the price and the payee before any
            signature leaves your machine.
          </p>
        </Reveal>

        <Reveal delay={0.1} className="min-w-0">
          <div className="overflow-hidden rounded-2xl border border-border bg-[#0b0c10]">
            <div className="flex items-center gap-2 border-b border-border px-4 py-3">
              <span className="size-2.5 rounded-full bg-muted" /><span className="size-2.5 rounded-full bg-muted" /><span className="size-2.5 rounded-full bg-muted" />
              <span className="ml-3 font-mono text-xs text-muted-foreground">agent.ts</span>
            </div>
            <pre className="overflow-x-auto py-4 font-mono text-[12.5px] leading-6"><div className="inline-block min-w-full">
              {LINES.map((l, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, x: reduced ? 0 : -8 }}
                  whileInView={{ opacity: 1, x: 0 }}
                  viewport={{ once: true }}
                  transition={{ delay: i * 0.04, duration: 0.4 }}
                  className="relative flex"
                >
                  {(l.added || l.changed) && (
                    <motion.span
                      aria-hidden
                      className={cn('absolute inset-0 origin-left', l.added ? 'bg-signed/10' : 'bg-primary/10')}
                      initial={{ scaleX: 0 }}
                      whileInView={{ scaleX: 1 }}
                      viewport={{ once: true }}
                      transition={{ delay: 0.6 + i * 0.05, duration: 0.7, ease: [0.16, 1, 0.3, 1] }}
                    />
                  )}
                  <span className="relative w-10 shrink-0 select-none pr-3 text-right text-muted-foreground/50">{i + 1}</span>
                  <span className={cn('relative w-4 shrink-0 select-none', l.added ? 'text-signed' : 'text-primary')}>
                    {l.added ? '+' : l.changed ? '~' : ''}
                  </span>
                  <code className="relative pr-6 text-foreground/90">{l.code || ' '}</code>
                </motion.div>
              ))}
            </div></pre>
          </div>
        </Reveal>
      </div>
    </section>
  )
}
