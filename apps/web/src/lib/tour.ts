/**
 * Guided tour of the console for a first-time visitor (a judge): open a channel, ask,
 * read the bill, stop paying mid-answer, pay again, close. Each step shows one of
 * Meter's guarantees and has a button that does it, so the whole flow takes about a
 * minute with no setup. Progress is read from the console's own state, so doing a step
 * by hand counts too.
 */
import { useSyncExternalStore } from 'react'
import { fromBaseUnits } from '@meter/protocol'
import { meter, type State } from './meterStore'

export type StepId = 'open' | 'ask' | 'bill' | 'stop' | 'resume' | 'close'
export const STEPS: StepId[] = ['open', 'ask', 'bill', 'stop', 'resume', 'close']

/** asked by the "ask" step: answered from the agents' reference answers */
export const TOUR_QUESTION = 'How does the payment channel work?'
/** asked by the "stop" step: long enough to run past one credit window */
export const LONG_QUESTION =
  'Explain in detail, step by step, how a one-way payment channel lets an AI agent pay per token: opening it, signing commitments while tokens stream, what happens if payments stop, and how it settles. Use at least six paragraphs.'

export interface TourState {
  active: boolean
  /** the answer whose bill the tour opened */
  billFor: string | null
  billSeen: boolean
  /** a stream paused at the credit window while signing was off */
  pausedMsg: string | null
  /** the "stop" step's answer finished before reaching the window */
  missedWindow: boolean
  /** pausedMsg finished (resumed, or the gateway gave up waiting) after signing came back */
  resumed: 'done' | 'gave-up' | null
  /** when the pause was first seen, ms, for the countdown */
  pausedAt: number | null
  startedAt: number | null
  finishedAt: number | null
  /** the stop step is waiting for its long answer to start streaming */
  arming: string | null
  /** a channel was open during this tour (a channel closed before it started does not count) */
  sawOpen: boolean
  /** messages that existed when the tour started, so only new answers count */
  firstMsg: number
}

const INITIAL: TourState = { active: false, billFor: null, billSeen: false, pausedMsg: null, missedWindow: false, resumed: null, pausedAt: null, startedAt: null, finishedAt: null, arming: null, sawOpen: false, firstMsg: 0 }

const lastAssistant = (s: State) => [...s.messages].reverse().find((m) => m.role === 'assistant')

class Tour {
  state: TourState = INITIAL
  private listeners = new Set<() => void>()
  private watching = false
  private stopFor: string | null = null

  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => { this.listeners.delete(l) }
  }
  get = () => this.state
  private set(p: Partial<TourState>) {
    this.state = { ...this.state, ...p }
    this.listeners.forEach((l) => l())
  }

  start = () => {
    this.stopFor = null
    const s = meter.get()
    this.set({ ...INITIAL, active: true, startedAt: Date.now(), firstMsg: s.status === 'closed' ? s.messages.length : 0 })
    if (!this.watching) {
      this.watching = true
      meter.subscribe(this.watch)
    }
    this.watch()
  }

  exit = () => this.set({ active: false })

  /** The current step: the first one not yet done. null when all are. */
  step(s: State = meter.get(), t: TourState = this.state): StepId | null {
    const opened = t.sawOpen || s.status === 'open' || s.status === 'closing'
    const closed = opened && s.status === 'closed'
    const done: Record<StepId, boolean> = {
      open: opened,
      ask: s.messages.slice(t.firstMsg).some((m) => m.role === 'assistant' && m.status === 'done'),
      bill: t.billSeen,
      stop: t.pausedMsg !== null,
      resume: t.resumed !== null,
      close: closed,
    }
    // closing the channel early ends the tour
    if (closed) return null
    return STEPS.find((id) => !done[id]) ?? null
  }

  /** Follow the console: notice a pause at the window, and the paused answer finishing. */
  private watch = () => {
    if (!this.state.active) return
    const s = meter.get()
    const t = this.state
    // start "stop paying" once the long answer is streaming
    if (t.arming) {
      const m = s.messages.find((x) => x.id === t.arming)
      if (m && m.completionTokens > 0 && s.paying) meter.setPaying(false)
      if (m && m.completionTokens > 0) this.set({ arming: null })
    }
    if (!t.pausedMsg) {
      const paused = s.messages.slice(t.firstMsg).find((m) => m.role === 'assistant' && m.status === 'paused')
      if (paused) this.set({ pausedMsg: paused.id, pausedAt: Date.now(), missedWindow: false })
      else if (this.stopFor) {
        const m = s.messages.find((x) => x.id === this.stopFor)
        if (m && (m.status === 'done' || m.status === 'aborted') && !this.state.missedWindow) this.set({ missedWindow: true })
      }
    } else if (!t.resumed) {
      const m = s.messages.find((x) => x.id === t.pausedMsg)
      if (m && s.paying && m.status === 'done') this.set({ resumed: 'done' })
      else if (m && m.status === 'aborted') this.set({ resumed: 'gave-up' })
    }
    if (!t.sawOpen && s.status === 'open') this.set({ sawOpen: true })
    if (this.state.sawOpen && s.status === 'closed' && !this.state.finishedAt) this.set({ finishedAt: Date.now() })
  }

  // --- what each step's button does -------------------------------------------------

  open = () => {
    const s = meter.get()
    const min = BigInt(s.discovery?.assets?.find((a) => a.code === s.payIn)?.minDeposit ?? s.discovery?.minDeposit ?? '0')
    const two = 20_000_000n
    void meter.open(fromBaseUnits(min > two ? min : two))
  }

  ask = () => void meter.send(TOUR_QUESTION)

  showBill = () => {
    const m = lastAssistant(meter.get())
    this.set({ billFor: m?.id ?? null, billSeen: true })
  }

  hideBill = () => this.set({ billFor: null })

  /** The visitor opened a bill themselves. */
  sawBill = () => {
    if (this.state.active && !this.state.billSeen) this.set({ billSeen: true })
  }

  /** Ask a long question and switch signing off as soon as it streams. */
  stopPaying = async () => {
    const s = meter.get()
    if (s.busy) return
    if (!s.paying) meter.setPaying(true) // catch up first: a request needs its prompt paid
    this.set({ missedWindow: false })
    const before = new Set(s.messages.map((m) => m.id))
    const sending = meter.send(LONG_QUESTION)
    const mine = meter.get().messages.find((m) => m.role === 'assistant' && !before.has(m.id))
    if (mine) {
      this.stopFor = mine.id
      this.set({ arming: mine.id })
    }
    await sending
  }

  resume = () => meter.setPaying(true)

  close = () => {
    if (!meter.get().paying) meter.setPaying(true)
    void meter.close()
  }
}

export const tour = new Tour()

export function useTour(): TourState {
  return useSyncExternalStore(tour.subscribe, tour.get, tour.get)
}
