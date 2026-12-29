import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ExternalLink, Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { explorerUrl, unitOf, useMeter } from '@/lib/meterStore'
import { STEPS, TOUR_QUESTION, tour, useTour, type StepId } from '@/lib/tour'
import { cn, fmtUnits } from '@/lib/utils'

const ease = [0.16, 1, 0.3, 1] as const

const LABEL: Record<StepId, string> = { open: 'Open', ask: 'Ask', bill: 'Bill', stop: 'Stop paying', resume: 'Pay again', close: 'Settle' }

/** Seconds since `from`, ticking. */
function useElapsed(from: number | null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (from === null) return
    const t = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(t)
  }, [from])
  return from === null ? 0 : Math.max(0, Math.floor((now - from) / 1000))
}

/**
 * The guided tour, as a strip under the console header: one step at a time, what it
 * shows, and a button that does it. Started from the landing page's "Try it in 60
 * seconds" (`#tour`) or the console's "Guided tour".
 */
export function TourStrip() {
  const t = useTour()
  const s = useMeter()
  const step = tour.step(s, t)
  const pausedFor = useElapsed(step === 'resume' ? t.pausedAt : null)
  if (!t.active) return null

  const stellar = s.mode === 'stellar'
  const unit = unitOf(s)
  const getsAsset = stellar && unit !== 'XLM' ? ` It first gets 2 test ${unit} with XLM on the testnet exchange (a funding transaction, not part of the session).` : ''
  const windowTokens = s.priceOut1k > 0n ? Number((s.W * 1000n) / s.priceOut1k) : 0
  const busy = s.busy || s.status === 'opening' || s.status === 'closing'
  const index = step ? STEPS.indexOf(step) : STEPS.length
  const took = t.startedAt && t.finishedAt ? Math.round((t.finishedAt - t.startedAt) / 1000) : null

  let title = ''
  let body: React.ReactNode = null
  let action: { label: string; run: () => void; disabled?: boolean } | null = null
  switch (step) {
    case 'open':
      title = 'Open a payment channel'
      body = stellar
        ? <>Deposit 2 {unit} into a one-way payment channel contract on Stellar testnet. {s.funding === 'wallet' && s.wallet ? 'Your wallet signs the deploy.' : 'A throwaway testnet wallet is funded for you, so there is nothing to set up.'}{getsAsset} This is transaction 1.</>
        : <>Deposit 2 {unit} into a one-way payment channel (on this gateway's simulated chain). This is transaction 1.</>
      action = { label: s.status === 'opening' ? s.opening ?? 'Opening…' : `Open a 2 ${unit} channel`, run: tour.open, disabled: busy || s.gateway !== 'online' }
      break
    case 'ask':
      title = 'Ask a question'
      body = <>The answer streams token by token. Your client counts every token itself and signs a commitment for the running total: off-chain, instant, no fee.</>
      action = { label: s.busy ? 'Streaming…' : `Ask “${TOUR_QUESTION}”`, run: tour.ask, disabled: busy }
      break
    case 'bill':
      title = 'Read the bill'
      body = <>Every answer has a bill: prompt and completion tokens times the price, each rounded up to a whole base unit, next to what your client counted and what the gateway's total rose by.</>
      action = { label: 'Show the bill', run: tour.showBill }
      break
    case 'stop':
      title = 'Stop paying mid-answer'
      body = (
        <>
          A long question, and signing switches off as soon as it streams. The gateway never runs more than one credit window
          {windowTokens > 0 && <> (about {windowTokens.toLocaleString()} tokens here)</>} ahead of your last signature, so it pauses: it can never be owed more than that.
          {t.missedWindow && <span className="mt-1 block text-primary">That answer ended inside the credit window, so nothing paused. Try once more.</span>}
        </>
      )
      action = { label: t.arming || (s.busy && !s.paying) ? 'Waiting for the window…' : t.missedWindow ? 'Try again' : 'Ask, then stop paying', run: () => void tour.stopPaying(), disabled: busy }
      break
    case 'resume':
      title = 'The stream is paused. Pay again'
      body = <>The gateway is holding the rest of the answer until you sign. Sign again and it carries on where it stopped. It waits about 10 seconds{pausedFor > 0 && <> ({Math.max(0, 10 - pausedFor)} s left)</>}, then ends the answer unpaid.</>
      action = { label: 'Start paying again', run: tour.resume, disabled: s.paying }
      break
    case 'close':
      title = 'Close and settle'
      body = (
        <>
          {t.resumed === 'gave-up' && <span className="mb-1 block text-primary">The gateway stopped waiting and ended that answer with payment_required rather than stream more on credit. The few tokens already sent are paid when you close.</span>}
          One transaction pays the gateway the highest amount you signed and refunds the rest of the deposit to you. Two transactions for the whole session.
        </>
      )
      action = { label: s.status === 'closing' ? 'Settling…' : 'Close and settle', run: tour.close, disabled: busy }
      break
    default:
      title = took !== null ? `Done in ${took} seconds` : 'Done'
      body = s.status === 'closed' ? (
        <>
          Paid {fmtUnits(s.paid ?? 0n, 7)} {unit} for every token you received, refunded {fmtUnits(s.refunded ?? 0n, 5)} {unit}, with {s.txCount} on-chain transaction{s.txCount === 1 ? '' : 's'}.
          {stellar && s.closeTx && (
            <a className="ml-1.5 inline-flex items-center gap-1 font-mono text-[11px] underline-offset-4 hover:underline" href={explorerUrl('tx', s.closeTx)} target="_blank" rel="noreferrer">
              close transaction <ExternalLink className="size-3" />
            </a>
          )}
        </>
      ) : null
  }

  return (
    <motion.section
      initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease }}
      aria-label="Guided tour"
      className="border-b border-primary/30 bg-primary/[0.06] px-4 py-3 sm:px-6"
    >
      <div className="mx-auto flex max-w-6xl flex-col gap-3 lg:flex-row lg:items-center lg:gap-6">
        <ol className="flex shrink-0 items-center gap-1.5 font-mono text-[10px]" aria-label="Tour steps">
          {STEPS.map((id, i) => (
            <li
              key={id}
              aria-current={i === index ? 'step' : undefined}
              className={cn(
                'flex items-center gap-1 rounded-full border px-2 py-0.5',
                i < index ? 'border-signed/40 text-signed' : i === index ? 'border-primary text-foreground' : 'border-border text-muted-foreground',
              )}
            >
              {i < index ? <Check className="size-3" /> : <span>{i + 1}</span>}
              <span className={cn(i === index ? 'inline' : 'hidden xl:inline')}>{LABEL[id]}</span>
            </li>
          ))}
        </ol>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={step ?? 'done'}
            initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -8 }} transition={{ duration: 0.25, ease }}
            className="min-w-0 flex-1"
          >
            <p className="text-sm font-medium">{title}</p>
            {body && <p className="mt-0.5 max-w-3xl text-[13px] leading-relaxed text-muted-foreground">{body}</p>}
          </motion.div>
        </AnimatePresence>
        <div className="flex shrink-0 items-center gap-2">
          {action ? (
            <Button size="sm" onClick={action.run} disabled={action.disabled}>
              {action.disabled && busy && <Loader2 className="animate-spin" />}
              {action.label}
            </Button>
          ) : (
            <>
              <Button size="sm" variant="outline" href="#trust" onClick={tour.exit}>See all guarantees</Button>
              <Button size="sm" onClick={tour.start}>Again</Button>
            </>
          )}
          <button onClick={tour.exit} className="rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="Exit the tour">
            <X className="size-4" />
          </button>
        </div>
      </div>
    </motion.section>
  )
}
