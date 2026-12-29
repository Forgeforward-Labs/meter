import { useRef, useState } from 'react'
import { useAnimationFrame, useReducedMotion } from 'motion/react'
import { TickTape } from '@/components/TickTape'
import { useGatewayStats } from '@/lib/gatewayStats'
import { niceStep, useWidth } from '@/lib/tape'
import { cn, fmtUnits } from '@/lib/utils'

const EXAMPLE = { total: 640, interval: 32, window: 5120n, pricePer1k: 20000 }
const HOLD_MS = 4000

/** An example session, used when no gateway is reachable. Prices match the default model. */
function useExampleTokens(enabled: boolean) {
  const reduced = useReducedMotion()
  const [tokens, setTokens] = useState(0)
  const acc = useRef(0)
  useAnimationFrame((_, dt) => {
    if (reduced || !enabled) return
    acc.current += dt
    if (acc.current < (tokens >= EXAMPLE.total ? HOLD_MS : 28)) return
    acc.current = 0
    setTokens(tokens >= EXAMPLE.total ? 0 : tokens + 1)
  })
  return reduced ? EXAMPLE.total : tokens
}

function useSession() {
  const stats = useGatewayStats()
  const latest = stats?.latest ?? null
  // the latest session's own asset and window: a gateway paid in several prices each in its own
  const unit = (stats?.latest?.token && stats.codes[stats.latest.token]) || (stats?.unit ?? 'XLM')
  const example = useExampleTokens(!latest)
  if (stats && latest) {
    const closed = latest.status === 'closed'
    return {
      title: latest.streaming ? 'Live session' : 'Latest session',
      state: latest.streaming ? 'streaming' : closed ? 'settled' : 'open, idle',
      live: latest.streaming,
      closed,
      tokens: latest.tokens,
      U: BigInt(latest.consumed),
      S: BigInt(latest.signed),
      W: BigInt(latest.window ?? stats.window),
      interval: stats.meterInterval,
      txs: latest.transactions,
      simulated: stats.channelMode === 'local',
      total: null,
      unit,
    }
  }
  const closed = example >= EXAMPLE.total
  const cost = (n: number) => BigInt(Math.ceil((n * EXAMPLE.pricePer1k) / 1000))
  return {
    title: 'Example session',
    state: closed ? 'settled' : 'streaming',
    live: false,
    closed,
    tokens: example,
    U: cost(example),
    S: cost(example - (example % EXAMPLE.interval)),
    W: EXAMPLE.window,
    interval: EXAMPLE.interval,
    txs: closed ? 2 : 1,
    simulated: false,
    total: EXAMPLE.total,
    unit,
  }
}

function Figure({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div>
      <dt className="text-[13px] leading-5 text-muted-foreground">{label}</dt>
      <dd className={cn('tabular mt-1 font-mono text-sm leading-5', className)}>{value}</dd>
    </div>
  )
}

/** The gateway's most recent session drawn as a tape: a transaction at each end, tokens and commitments between. */
export function SessionTape() {
  const s = useSession()
  const [ref, width] = useWidth<HTMLDivElement>()

  const slots = Math.max(20, Math.floor(width / 5))
  const step = niceStep((s.total ?? s.tokens) / slots)
  // A settled session fills the tape; an open one leaves room to grow.
  const total = s.total ?? (s.closed ? Math.max(1, s.tokens) : step * slots)
  const signedTokens = s.U > 0n ? Number((BigInt(s.tokens) * s.S) / s.U) : 0
  // Long sessions: one notch stands for several commitments, so notches never touch.
  const perNotch = niceStep((16 * total) / (Math.max(1, width) * s.interval))
  const unpaid = s.U > s.S ? s.U - s.S : 0n

  return (
    <section aria-label={s.title} className="rounded-2xl border border-border bg-card p-5 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-x-12 gap-y-6">
        <div>
          <p className="flex items-center gap-2 text-[13px] leading-5 text-muted-foreground">
            <span className={cn('size-2 rounded-full', s.live ? 'bg-signed' : 'bg-muted-foreground/60')} />
            {s.title}, {s.state}
          </p>
          <p className="tabular mt-1 font-display text-4xl font-semibold tracking-tight">
            {s.tokens.toLocaleString('en-US')}
            <span className="ml-2 font-sans text-sm font-normal tracking-normal text-muted-foreground">tokens</span>
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-x-8 gap-y-4 sm:grid-cols-4">
          <Figure label="Consumed U" value={`${fmtUnits(s.U, 5)} ${s.unit}`} className="text-primary" />
          <Figure label="Signed S" value={`${fmtUnits(s.S, 5)} ${s.unit}`} className="text-signed" />
          <Figure label="Unpaid U − S" value={`${fmtUnits(unpaid, 5)} ${s.unit}`} />
          <Figure label="Window W" value={`${fmtUnits(s.W, 5)} ${s.unit}`} />
        </dl>
      </div>

      <div className="mt-6 flex items-stretch gap-2">
        <span className="w-1 shrink-0 rounded-full bg-foreground" />
        <div ref={ref} className="h-20 min-w-0 flex-1 overflow-hidden">
          {width > 0 && (
            <TickTape
              width={width}
              height={80}
              total={total}
              step={step}
              consumed={s.tokens}
              signed={signedTokens}
              notchEvery={s.interval * perNotch}
            />
          )}
        </div>
        <span className={cn('w-1 shrink-0 rounded-full', s.closed ? 'bg-foreground' : 'bg-foreground/15')} />
      </div>
      <div className="mt-2 flex justify-between text-[13px] leading-5">
        <span>Open</span>
        <span className={s.closed ? undefined : 'text-muted-foreground'}>{s.closed ? 'Settled' : 'Not settled yet'}</span>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-8 gap-y-2 border-t border-border pt-4 text-[13px] leading-5 text-muted-foreground">
        <ul className="flex flex-wrap gap-x-6 gap-y-2">
          <li className="flex items-center gap-2">
            <span className="h-3 w-0.5 bg-primary" />
            {step === 1 ? '1 token' : `${step.toLocaleString('en-US')} tokens`}
          </li>
          <li className="flex items-center gap-2">
            <span className="h-3 w-0.5 bg-signed" />
            {perNotch === 1 ? '1 signed commitment' : `${perNotch.toLocaleString('en-US')} signed commitments`}
          </li>
        </ul>
        <p>
          {s.simulated ? 'Transactions (simulated chain)' : 'On-chain transactions'}
          <span className="tabular ml-2 font-mono text-foreground">{s.txs}</span>
        </p>
      </div>
    </section>
  )
}
