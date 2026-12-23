/**
 * Client-side simulation of a Meter session, following the SRD protocol:
 * U = consumed, S = signed, W = credit window, K = meter interval.
 * Amounts are integer base units (7 decimals). Nothing here touches a network;
 * swap this store for the real SDK when the gateway exists.
 */
import { useSyncExternalStore } from 'react'
import { fakeStrKey, randomHex } from './utils'

export const PRICE_IN_1K = 5_000 // 0.0005 XLM per 1k prompt tokens
export const PRICE_OUT_1K = 20_000 // 0.002 XLM per 1k completion tokens
export const WINDOW_TOKENS = 40 // demo value so a short answer can hit it; SRD default is 256
export const W = Math.ceil((WINDOW_TOKENS * PRICE_OUT_1K) / 1000)
export const K = 16
const TOKEN_MS = 34
const COMMIT_LATENCY_MS = 180
const PAUSE_TIMEOUT_MS = 4000

export type ChannelStatus = 'none' | 'opening' | 'open' | 'closing' | 'closed'
export type MsgStatus = 'streaming' | 'paused' | 'done' | 'aborted'
export interface Message {
  id: string
  role: 'user' | 'assistant'
  text: string
  status: MsgStatus
  promptTokens: number
  completionTokens: number
  cost: number
  note?: string
}
export type LogKind = 'meter' | 'commit' | 'tx' | 'info' | 'warn'
export interface LogEntry { id: string; at: number; kind: LogKind; text: string }

export interface State {
  status: ChannelStatus
  channel?: string
  funder?: string
  deposit: number
  deployTx?: string
  closeTx?: string
  paid?: number
  refunded?: number
  U: number
  S: number
  promptTokens: number
  completionTokens: number
  paying: boolean
  busy: boolean
  messages: Message[]
  log: LogEntry[]
  txCount: number
}

const initial: State = {
  status: 'none', deposit: 0, U: 0, S: 0, promptTokens: 0, completionTokens: 0,
  paying: true, busy: false, messages: [], log: [], txCount: 0,
}

export function tokenize(text: string): string[] {
  const parts = text.match(/\s*[A-Za-z0-9']+|\s*[^\sA-Za-z0-9']/g) ?? []
  const out: string[] = []
  for (const p of parts) {
    if (p.trim().length <= 6) { out.push(p); continue }
    for (let i = 0; i < p.length; i += 5) out.push(p.slice(i, i + 5))
  }
  return out
}

const costOf = (tokens: number, per1k: number) => Math.ceil((tokens * per1k) / 1000)

const REPLIES: { match: RegExp; text: string }[] = [
  {
    match: /channel|commit|close|settle/i,
    text:
      "A payment channel is a contract that holds your deposit. While I stream, you sign cumulative commitments for exactly the tokens you counted, off-chain, so no transaction is needed per token. When the session closes, the gateway submits the highest commitment: it gets paid that amount, and the rest of the deposit goes back to you. Two transactions in total, however long we talk. If you stop signing, I stop streaming after one credit window, so neither side can lose more than that.",
  },
  {
    match: /stellar|xlm|soroban|mpp/i,
    text:
      "Meter runs on Stellar's Machine Payments Protocol in channel mode. Your client deploys a one-way-channel contract with a deposit, then every request settles through signed commitments that the gateway verifies by simulating the contract, with no fee. Stellar only sees the deploy and the close. On testnet the demo uses XLM through its Stellar Asset Contract, so Friendbot can fund everything; switching to USDC is a configuration change.",
  },
  {
    match: /price|cost|cheap|pay|token/i,
    text:
      "You pay per token, not per request. Prompt tokens cost 0.0005 XLM per thousand and completion tokens 0.002 XLM per thousand. The meter on the right shows what has been consumed and what you have signed. A short answer costs less than a long one, and if you stop a response halfway, you only pay for the part you received. Your guard also caps the total budget and the maximum price, so a buggy agent cannot drain the deposit.",
  },
]
const DEFAULT_REPLY =
  "Here's the short version. This answer is being metered as it streams: every sixteen tokens the gateway sends a meter event, your client checks the count against what it actually received, and signs a commitment for that amount. The gateway never runs more than one credit window ahead of your signatures. Try switching off payments in the meter panel while I talk, and watch me pause, then stop with payment required."

type Listener = () => void

class MeterStore {
  state: State = initial
  private listeners = new Set<Listener>()
  private timers = new Set<ReturnType<typeof setTimeout>>()
  private pauseTimer?: ReturnType<typeof setTimeout>
  private resume?: () => void

  subscribe = (l: Listener) => { this.listeners.add(l); return () => this.listeners.delete(l) }
  get = () => this.state
  private set(patch: Partial<State> | ((s: State) => Partial<State>)) {
    const p = typeof patch === 'function' ? patch(this.state) : patch
    this.state = { ...this.state, ...p }
    this.listeners.forEach((l) => l())
  }
  private later(fn: () => void, ms: number) {
    const t = setTimeout(() => { this.timers.delete(t); fn() }, ms)
    this.timers.add(t)
    return t
  }
  private log(kind: LogKind, text: string) {
    this.set((s) => ({ log: [{ id: randomHex(8), at: Date.now(), kind, text }, ...s.log].slice(0, 80) }))
  }
  private patchMsg(id: string, patch: Partial<Message>) {
    this.set((s) => ({ messages: s.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)) }))
  }

  reset = () => {
    this.timers.forEach(clearTimeout); this.timers.clear()
    if (this.pauseTimer) clearTimeout(this.pauseTimer)
    this.state = { ...initial }
    this.listeners.forEach((l) => l())
  }

  open = (depositXlm: number) => {
    if (this.state.status !== 'none' && this.state.status !== 'closed') return
    const deposit = Math.round(depositXlm * 1e7)
    this.state = { ...initial, paying: this.state.paying, status: 'opening', deposit }
    this.listeners.forEach((l) => l())
    this.log('info', `Deploying one-way-channel with ${depositXlm} XLM deposit…`)
    this.later(() => {
      const tx = randomHex(64)
      this.set((s) => ({ status: 'open', channel: fakeStrKey('C'), funder: fakeStrKey('G'), deployTx: tx, txCount: s.txCount + 1 }))
      this.log('tx', `Channel deployed · tx ${tx.slice(0, 10)}…`)
      this.log('info', 'Session registered with gateway')
    }, 1400)
  }

  setPaying = (paying: boolean) => {
    this.set({ paying })
    this.log(paying ? 'info' : 'warn', paying ? 'Client resumed signing' : 'Client stopped signing commitments')
    if (paying && this.resume) { const r = this.resume; this.resume = undefined; r() }
  }

  private commit(target: number, reason: string) {
    const s = this.state
    const amount = Math.min(target, s.deposit)
    if (amount <= s.S) return
    this.set({ S: amount })
    this.log('commit', `Signed S = ${amount.toLocaleString()} (${reason})`)
  }

  send = (prompt: string) => {
    const s = this.state
    if (s.status !== 'open' || s.busy || !prompt.trim()) return
    const pt = tokenize(prompt).length
    const userMsg: Message = { id: randomHex(8), role: 'user', text: prompt, status: 'done', promptTokens: pt, completionTokens: 0, cost: 0 }
    const reply = (REPLIES.find((r) => r.match.test(prompt))?.text ?? DEFAULT_REPLY)
    const tokens = tokenize(reply)
    const id = randomHex(8)
    const base = s.U
    const promptCost = costOf(pt, PRICE_IN_1K)
    const msg: Message = { id, role: 'assistant', text: '', status: 'streaming', promptTokens: pt, completionTokens: 0, cost: promptCost }
    this.set((st) => ({ busy: true, messages: [...st.messages, userMsg, msg], U: base + promptCost, promptTokens: st.promptTokens + pt }))

    if (this.state.U - this.state.S > W) {
      if (!this.state.paying) {
        this.patchMsg(id, { status: 'aborted', note: '402 payment required before streaming' })
        this.set({ busy: false })
        this.log('warn', '402 payment_required · prompt exceeds unpaid window')
        return
      }
      this.commit(this.state.U, '402 retry')
    }

    let i = 0
    const step = () => {
      const st = this.state
      if (i >= tokens.length) return finish()
      const nextU = base + promptCost + costOf(i + 1, PRICE_OUT_1K)
      if (nextU > st.deposit) {
        this.patchMsg(id, { status: 'aborted', note: 'Deposit exhausted · top up or close' })
        this.set({ busy: false }); this.log('warn', 'Deposit exhausted'); return
      }
      if (nextU - st.S > W) {
        // credit window reached: pause, wait for a commitment, then abort
        this.patchMsg(id, { status: 'paused', note: 'Credit window reached · waiting for payment' })
        this.log('warn', `Window full (U − S = ${(st.U - st.S).toLocaleString()}) · stream paused`)
        this.resume = () => { if (this.pauseTimer) clearTimeout(this.pauseTimer); this.commit(this.state.U, 'resume'); this.patchMsg(id, { status: 'streaming', note: undefined }); this.later(step, TOKEN_MS) }
        this.pauseTimer = setTimeout(() => {
          this.resume = undefined
          this.patchMsg(id, { status: 'aborted', note: 'finish_reason: payment_required' })
          this.set({ busy: false })
          this.log('warn', 'Stream aborted · payment_required')
        }, PAUSE_TIMEOUT_MS)
        return
      }
      const t = tokens[i++]
      const m = this.state.messages.find((x) => x.id === id)!
      this.patchMsg(id, { text: m.text + t, completionTokens: i, cost: nextU - base })
      this.set((x) => ({ U: nextU, completionTokens: x.completionTokens + 1 }))
      if (i % K === 0) {
        const u = nextU
        this.log('meter', `meter · ${i} tokens · U = ${u.toLocaleString()}`)
        if (this.state.paying) this.later(() => this.state.paying && this.commit(u, `${i} tokens`), COMMIT_LATENCY_MS)
      }
      this.later(step, TOKEN_MS)
    }
    const finish = () => {
      const u = this.state.U
      this.log('meter', `meter · final · U = ${u.toLocaleString()}`)
      if (this.state.paying) this.later(() => this.commit(u, 'final'), COMMIT_LATENCY_MS)
      this.patchMsg(id, { status: 'done' })
      this.set({ busy: false })
    }
    this.later(step, 260)
  }

  close = () => {
    const s = this.state
    if (s.status !== 'open' || s.busy) return
    this.set({ status: 'closing' })
    if (s.U > s.S) this.log('warn', `Unpaid U − S = ${(s.U - s.S).toLocaleString()} is the gateway's loss (≤ W)`)
    this.log('info', `Closing channel with S = ${s.S.toLocaleString()}…`)
    this.later(() => {
      const tx = randomHex(64)
      this.set((x) => ({ status: 'closed', closeTx: tx, paid: x.S, refunded: x.deposit - x.S, txCount: x.txCount + 1 }))
      this.log('tx', `Settled · tx ${tx.slice(0, 10)}… · refund ${(this.state.refunded ?? 0).toLocaleString()}`)
    }, 1500)
  }
}

export const meter = new MeterStore()
export function useMeter() {
  return useSyncExternalStore(meter.subscribe, meter.get, meter.get)
}
