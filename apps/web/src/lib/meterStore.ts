/**
 * Console state, backed by the real Meter SDK and the official OpenAI SDK.
 *
 * - local gateway (CHANNEL_MODE=local): channels live on the gateway's fake chain.
 * - stellar gateway: the deposit comes from the user's connected wallet (one
 *   signature, for the deploy), or from a throwaway testnet wallet funded by
 *   Friendbot. Either way the commitment key is generated in the tab.
 *
 * All money is bigint base units.
 */
import { useSyncExternalStore } from 'react'
import OpenAI from 'openai'
import { Keypair } from '@stellar/stellar-sdk'
import { FINISH_PAYMENT_REQUIRED, assetOf, fromBaseUnits, isNative, toBaseUnits, type AcceptedAsset, type AssetInfo, type Discovery, type ModelPrice, type ReceiptBundle } from '@meter/protocol'
import { MeterClient, OverReportError, acquireAsset, assetHolding, devChannelOpener, friendbot, stellarChannelOpener, type ChannelOpener, type TxSigner } from '@meter/sdk'
import { randomHex } from './utils'
import type { GatewayBilling } from './bill'
import { AGENTS, defaultLanguage, languageReminder, preferredModel, systemPrompt } from './agents'
import { assertWalletNetwork, connectWallet, disconnectWallet, rememberedWallet, walletError, walletSigner, xlmBalance, type ConnectedWallet } from './wallet'

import { gatewayUrl, isDefaultGateway, setGatewayUrl } from './gateway'
const PAYEES: string[] = (import.meta.env.VITE_METER_PAYEES ?? '').split(',').filter(Boolean)
const STALL_MS = 700

/** who funds the channel on a stellar gateway */
export type Funding = 'wallet' | 'demo'
export interface WalletState extends ConnectedWallet {
  /** native XLM in base units; null = account not created yet; undefined = not loaded */
  balance?: bigint | null
  /** the gateway's asset when it is not XLM (USDC): base units, null = no trustline yet */
  assetBalance?: bigint | null
}

/** The asset amounts are in: what this console pays in, else what the gateway bills in. */
export const unitOf = (s: Pick<State, 'discovery'> & Partial<Pick<State, 'payIn'>>): string => s.payIn || assetOf(s.discovery).code

/** Every asset a gateway accepts, the pricing asset first; a single-asset gateway lists just its own. */
export function acceptedAssets(d: Discovery): AcceptedAsset[] {
  const a = assetOf(d)
  return d.assets ?? [{ code: a.code, ...(a.issuer ? { issuer: a.issuer } : {}), token: d.token, models: d.models, window: d.window, minDeposit: d.minDeposit, available: true }]
}
const termsOf = (d: Discovery, code: string): AcceptedAsset => acceptedAssets(d).find((x) => x.code === code) ?? acceptedAssets(d)[0]!
export function useUnit(): string {
  return unitOf(useMeter())
}

export type ChannelStatus = 'none' | 'opening' | 'open' | 'closing' | 'closed'
export type MsgStatus = 'streaming' | 'paused' | 'done' | 'aborted'
export interface Message {
  id: string
  role: 'user' | 'assistant'
  text: string
  status: MsgStatus
  promptTokens: number
  completionTokens: number
  cost: bigint
  note?: string
  /** model and agent that answered (assistant messages) */
  model?: string
  agent?: string
  /** what the gateway reported for this answer, for the bill (assistant messages) */
  billing?: GatewayBilling
  /** the gateway's signed receipt for this answer, and whether the client's checks of it passed */
  receipt?: { bundle: ReceiptBundle; ok: boolean }
}
export type LogKind = 'meter' | 'commit' | 'tx' | 'info' | 'warn'
export interface LogEntry { id: string; at: number; kind: LogKind; text: string; href?: string }

export interface State {
  /** the gateway this console talks to (normalized) */
  gatewayUrl: string
  gateway: 'connecting' | 'online' | 'offline'
  discovery: Discovery | null
  mode: 'local' | 'stellar' | null
  /** every model the gateway offers, with its price in the asset paid in (`payIn`) */
  models: ModelPrice[]
  /** the asset to pay in: the gateway's pricing asset, or another it accepts at a live rate */
  payIn: string
  /** selected model id; priceIn1k/priceOut1k below are its prices */
  model: string
  agent: string
  language: string
  backend: string
  W: bigint
  K: number
  priceIn1k: bigint
  priceOut1k: bigint
  status: ChannelStatus
  opening?: string
  channel?: string
  funder?: string
  wallet: WalletState | null
  walletBusy: boolean
  funding: Funding
  deposit: bigint
  deployTx?: string
  closeTx?: string | null
  paid?: bigint
  refunded?: bigint
  U: bigint
  S: bigint
  promptTokens: number
  completionTokens: number
  paying: boolean
  busy: boolean
  messages: Message[]
  log: LogEntry[]
  txCount: number
  /** the client's completion-token count next to the gateway's, for the whole session */
  audit: Audit
}

export interface Audit {
  own: number
  gateway: number
  /** set when the client caught the gateway over-reporting and refused to pay */
  refused: null | { claimed: number; counted: number }
}
const noAudit: Audit = { own: 0, gateway: 0, refused: null }

interface Prefs { model?: string; agent?: string; language?: string; payIn?: string }
const PREFS_KEY = 'meter.prefs'
function prefs(): Prefs {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Prefs } catch { return {} }
}
function savePrefs(p: Prefs) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs(), ...p })) } catch { /* storage unavailable */ }
}
/** `ollama/qwen2.5:0.5b` → `qwen2.5:0.5b` */
const modelName = (id: string) => id.replace(/^(ollama|openrouter|claude|demo)\//, '')

/**
 * A first visit starts on the gateway's first OpenRouter model, in the order of its
 * OPENROUTER_MODELS, when it offers one: a hosted model answers open questions far more
 * steadily than a small self-hosted one. `openrouter/free` routes to a different model
 * each time, so it is a last resort. Without OpenRouter, the gateway's first model.
 */
function firstChoice(ids: string[]): string {
  const hosted = ids.filter((id) => id.startsWith('openrouter/'))
  return hosted.find((id) => id !== 'openrouter/openrouter/free') ?? hosted[0] ?? ids[0]!
}

const agentById = (id: string) => AGENTS.find((a) => a.id === id) ?? AGENTS[0]!

const initial: State = {
  gatewayUrl: gatewayUrl(), gateway: 'connecting', discovery: null, mode: null, models: [], payIn: '', model: '', agent: prefs().agent ?? 'assistant', language: prefs().language ?? defaultLanguage(), backend: '', W: 0n, K: 0, priceIn1k: 0n, priceOut1k: 0n,
  status: 'none', deposit: 0n, U: 0n, S: 0n, promptTokens: 0, completionTokens: 0,
  paying: true, busy: false, messages: [], log: [], txCount: 0, audit: noAudit,
  wallet: rememberedWallet(), walletBusy: false, funding: rememberedWallet() ? 'wallet' : 'demo',
}


export function explorerUrl(kind: 'tx' | 'contract' | 'account', id: string): string | undefined {
  return id ? `https://stellar.expert/explorer/testnet/${kind}/${id}` : undefined
}

type Listener = () => void

class MeterStore {
  state: State = initial
  private listeners = new Set<Listener>()
  private client: MeterClient | null = null
  /** completion tokens of finished answers, by the client's count and by the gateway's */
  private audited = { own: 0, gateway: 0 }
  /** the gateway's running total U at the end of the last answer */
  private gatewayU = 0n
  /** the answer now streaming, whose bill the next meter events update */
  private billing: { id: string; startU: bigint } | null = null
  private ai: OpenAI | null = null
  private abort: AbortController | null = null

  subscribe = (l: Listener) => { this.listeners.add(l); return () => { this.listeners.delete(l) } }
  get = () => this.state
  private set(patch: Partial<State> | ((s: State) => Partial<State>)) {
    const p = typeof patch === 'function' ? patch(this.state) : patch
    this.state = { ...this.state, ...p }
    this.listeners.forEach((l) => l())
  }
  private log(kind: LogKind, text: string, href?: string) {
    this.set((s) => ({ log: [{ id: randomHex(8), at: Date.now(), kind, text, ...(href ? { href } : {}) }, ...s.log].slice(0, 120) }))
  }
  private patchMsg(id: string, patch: Partial<Message>) {
    this.set((s) => ({ messages: s.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)) }))
  }
  /** Mirror the SDK's ledger (its own count, never the gateway's) into UI state. */
  private sync() {
    const l = this.client?.ledger
    if (!l) return
    this.set({ U: l.U, S: l.S, promptTokens: l.promptTokens, completionTokens: l.completionTokens })
  }

  private connecting = 0

  connect = async () => {
    const attempt = ++this.connecting
    const url = gatewayUrl()
    this.set({ gatewayUrl: url, gateway: 'connecting' })
    try {
      const res = await fetch(`${url}/.well-known/meter`)
      if (!res.ok) throw new Error(String(res.status))
      const d = (await res.json()) as Discovery
      if (attempt !== this.connecting) return // switched gateways meanwhile
      const ids = d.models.map((m) => m.id)
      const saved = prefs().model
      const model = saved && ids.includes(saved) ? saved : preferredModel(agentById(this.state.agent), ids, firstChoice(ids))
      const codes = acceptedAssets(d).map((a) => a.code)
      const payIn = prefs().payIn && codes.includes(prefs().payIn!) ? prefs().payIn! : codes[0]!
      this.set({ gateway: 'online', discovery: d, mode: d.channelMode, backend: d.backend ?? '', K: d.meterInterval })
      this.applyTerms(termsOf(d, payIn), model)
      void this.refreshBalance()
    } catch {
      if (attempt === this.connecting) this.set({ gateway: 'offline' })
    }
  }

  /**
   * Payees the guard accepts. The default gateway uses VITE_METER_PAYEES; a gateway the
   * developer typed in is pinned to the payee it announced when the console connected
   * (shown in the gateway picker), so it can't change between connect and deposit.
   */
  private payees(d: Discovery): string[] {
    return isDefaultGateway(this.state.gatewayUrl) ? PAYEES : [d.payee]
  }

  /** True while a channel is in flight on the current gateway: switching then would strand it. */
  get canSwitchGateway(): boolean {
    const st = this.state.status
    return st === 'none' || st === 'closed'
  }

  /**
   * Point the console at another gateway (`null` = the default). Only between sessions:
   * a channel is tied to the gateway that registered it.
   */
  setGateway = async (url: string | null) => {
    if (!this.canSwitchGateway) throw new Error('Close the channel before switching gateways')
    const next = setGatewayUrl(url)
    this.reset()
    this.set({ gatewayUrl: next, discovery: null, mode: null, models: [], payIn: '', model: '', backend: '', W: 0n, K: 0, priceIn1k: 0n, priceOut1k: 0n })
    this.log('info', `Gateway · ${next}`)
    await this.connect()
  }

  reset = () => {
    this.abort?.abort()
    this.client = null
    this.ai = null
    const { gatewayUrl, gateway, discovery, mode, models, payIn, model, agent, language, backend, W, K, priceIn1k, priceOut1k, paying, wallet, funding } = this.state
    this.state = { ...initial, gatewayUrl, gateway, discovery, mode, models, payIn, model, agent, language, backend, W, K, priceIn1k, priceOut1k, paying, wallet, funding }
    this.listeners.forEach((l) => l())
    // fresh prices for the next channel: a live exchange rate has moved since the last one
    if (discovery?.assets) void this.connect()
  }

  connectWallet = async () => {
    const d = this.state.discovery
    if (!d || this.state.walletBusy) return
    this.set({ walletBusy: true })
    try {
      const w = await connectWallet(d.network)
      this.set({ wallet: w, funding: 'wallet' })
      this.log('info', `Wallet connected · ${w.walletId} · ${w.address.slice(0, 8)}…`, explorerUrl('account', w.address))
      void this.refreshBalance()
    } catch (e) {
      const msg = walletError(e)
      // closing the picker is not an error worth logging
      if (!/closed|no wallet/i.test(msg)) this.log('warn', `Wallet: ${msg}`)
    } finally {
      this.set({ walletBusy: false })
    }
  }

  disconnectWallet = async () => {
    await disconnectWallet()
    this.set({ wallet: null, funding: 'demo' })
    this.log('info', 'Wallet disconnected')
  }

  setFunding = (funding: Funding) => this.set({ funding })

  /** Show prices and the window in `a`, the asset this console will pay in. */
  private applyTerms(a: AcceptedAsset, model = this.state.model) {
    const models = a.available ? a.models : this.state.discovery?.models ?? []
    this.set({ payIn: a.code, models, W: BigInt(a.available ? a.window : this.state.discovery?.window ?? '0') })
    this.selectModel(models.some((m) => m.id === model) ? model : models[0]?.id ?? '')
  }

  /** Pay in another accepted asset; only between sessions, since a channel holds one asset. */
  setPayIn = (code: string) => {
    const d = this.state.discovery
    if (!d || (this.state.status !== 'none' && this.state.status !== 'closed')) return
    savePrefs({ payIn: code })
    this.applyTerms(termsOf(d, code))
    void this.refreshBalance()
    void this.connect() // re-quote: discovery carries the gateway's latest rate
  }

  private selectModel(id: string) {
    const m = this.state.models.find((x) => x.id === id)
    if (!m) return
    this.set({ model: m.id, priceIn1k: BigInt(m.priceIn1k), priceOut1k: BigInt(m.priceOut1k) })
  }

  setModel = (id: string) => {
    if (this.state.busy) return
    this.selectModel(id)
    savePrefs({ model: id })
  }

  /** Switching provider moves to the agent's preferred model among that provider's models. */
  setProvider = (provider: string) => {
    if (this.state.busy) return
    const ids = this.state.models.filter((m) => providerOf(m) === provider).map((m) => m.id)
    if (!ids.length) return
    this.setModel(preferredModel(agentById(this.state.agent), ids, ids[0]!))
  }

  /** Switching agent also moves to its preferred model on the same provider, which the user can still change. */
  setAgent = (id: string) => {
    if (this.state.busy) return
    const agent = agentById(id)
    const current = this.state.models.find((m) => m.id === this.state.model)
    const ids = this.state.models.filter((m) => !current || providerOf(m) === providerOf(current)).map((m) => m.id)
    const model = preferredModel(agent, ids, this.state.model)
    this.set({ agent: agent.id })
    this.selectModel(model)
    savePrefs({ agent: agent.id, model })
  }

  setLanguage = (language: string) => {
    this.set({ language })
    savePrefs({ language })
  }

  refreshBalance = async () => {
    const w = this.state.wallet
    const d = this.state.discovery
    if (!w || !d || d.channelMode !== 'stellar') return
    try {
      const asset = this.payAsset(d)
      if (isNative(asset)) {
        const balance = await xlmBalance(w.address, d.network)
        if (this.state.wallet?.address === w.address) this.set({ wallet: { ...w, balance, assetBalance: undefined } })
        return
      }
      const h = await assetHolding(w.address, asset, d.network)
      if (this.state.wallet?.address === w.address) this.set({ wallet: { ...w, balance: h.exists ? h.xlm : null, assetBalance: h.trusted ? h.balance : null } })
    } catch { /* balance is informational */ }
  }

  private async walletOpener(d: Discovery, w: WalletState, deposit: bigint): Promise<ChannelOpener> {
    this.set({ opening: 'Checking wallet network…', funder: w.address })
    await assertWalletNetwork(d.network)
    if ((await xlmBalance(w.address, d.network)) === null) {
      if (d.network !== 'stellar:testnet') throw new Error('this wallet account does not exist on the network yet; fund it first')
      this.set({ opening: 'Creating your testnet account with Friendbot…' })
      this.log('info', `Wallet account not on testnet yet · Friendbot`, explorerUrl('account', w.address))
      await friendbot(w.address)
    }
    const signer = walletSigner(w.address, d.network)
    await this.ensureAsset(d, signer, deposit, `Approve getting test ${this.state.payIn} in your wallet…`)
    this.set({ opening: 'Approve the deploy in your wallet…' })
    this.log('info', `Waiting for ${w.walletId} to sign the channel deploy`)
    const funder: TxSigner = {
      publicKey: signer.publicKey,
      signTransaction: async (txXdr, passphrase) => {
        const signed = await signer.signTransaction(txXdr, passphrase)
        this.set({ opening: 'Deploying channel with deposit…' })
        this.log('info', 'Deploy signed in the wallet · submitting')
        return signed
      },
    }
    return stellarChannelOpener({ funder, network: d.network, refundWaitingPeriod: 17_280 })
  }

  /**
   * A gateway billing in USDC (or another classic asset): make sure the funder holds the
   * deposit, adding the trustline and on testnet buying the rest with its XLM. One extra
   * transaction before the deploy, and none when the wallet already holds enough.
   */
  /** The asset this console pays in, as code and issuer. */
  private payAsset(d: Discovery): AssetInfo {
    const a = termsOf(d, this.state.payIn)
    return a.issuer ? { code: a.code, issuer: a.issuer } : { code: a.code }
  }

  private async ensureAsset(d: Discovery, signer: Keypair | TxSigner, deposit: bigint, prompt: string): Promise<void> {
    const asset = this.payAsset(d)
    if (isNative(asset)) return
    const who = typeof signer.publicKey === 'function' ? signer.publicKey() : signer.publicKey
    const h = await assetHolding(who, asset, d.network)
    if (h.trusted && h.balance >= deposit) return
    this.set({ opening: prompt })
    this.log('info', h.trusted ? `Buying ${fromBaseUnits(deposit - h.balance)} test ${asset.code} with XLM on the testnet exchange` : `Adding a ${asset.code} trustline and buying ${fromBaseUnits(deposit - h.balance)} ${asset.code} with XLM`)
    const r = await acquireAsset(signer, asset, deposit, d.network)
    if (r.hash) this.log('tx', `Got ${fromBaseUnits(r.bought)} ${asset.code} · tx ${r.hash.slice(0, 10)}… (funding, not part of the session)`, explorerUrl('tx', r.hash))
  }

  private async makeOpener(d: Discovery, deposit: bigint): Promise<ChannelOpener> {
    if (d.channelMode === 'local') return devChannelOpener(this.state.gatewayUrl, fetch, this.state.wallet ? { funder: this.state.wallet.address } : {})
    if (this.state.funding === 'wallet' && this.state.wallet) return this.walletOpener(d, this.state.wallet, deposit)
    const wallet = Keypair.random()
    this.set({ opening: 'Funding a throwaway testnet wallet…', funder: wallet.publicKey() })
    this.log('info', `Demo wallet ${wallet.publicKey().slice(0, 8)}… · Friendbot`, explorerUrl('account', wallet.publicKey()))
    await friendbot(wallet.publicKey())
    await this.ensureAsset(d, wallet, deposit, `Getting test ${this.state.payIn} for the throwaway wallet…`)
    this.set({ opening: 'Deploying channel with deposit…' })
    return stellarChannelOpener({ funder: wallet, network: d.network, refundWaitingPeriod: 17_280 })
  }

  open = async (depositXlm: string) => {
    const d = this.state.discovery
    if (!d || (this.state.status !== 'none' && this.state.status !== 'closed')) return
    let deposit: bigint
    try { deposit = toBaseUnits(depositXlm) } catch { return }
    this.set({ status: 'opening', deposit, opening: 'Preparing…' })
    try {
      const terms = termsOf(d, this.state.payIn)
      if (!terms.available) throw new Error(`${terms.code} is not accepted right now: ${terms.reason ?? 'no exchange rate'}`)
      const pricing = terms.code === assetOf(d).code
      const slack = (x: bigint) => (pricing ? x : x + x / 10n + 1n)
      const opener = await this.makeOpener(d, deposit)
      const client = new MeterClient({
        gatewayUrl: this.state.gatewayUrl,
        opener,
        // allow every model the gateway listed at open time; any later price rise is refused
        // allow every model listed at open time, in the asset paid in; a live rate may move by up to 10% before the open locks it
        guard: { budget: deposit, maxPriceOut1k: slack(maxOf(terms.models.map((m) => BigInt(m.priceOut1k)))), maxPriceIn1k: slack(maxOf(terms.models.map((m) => BigInt(m.priceIn1k)))), payees: this.payees(d) },
        onMeter: (ev, _l, own) => {
          this.log('meter', `meter${ev.final ? ' · final' : ''} · ${ev.tokens.completion} tokens · U = ${ev.u}`)
          const a = this.audited
          this.set({ audit: { own: a.own + own.completion, gateway: a.gateway + ev.tokens.completion, refused: null } })
          if (ev.final) this.audited = { own: a.own + own.completion, gateway: a.gateway + ev.tokens.completion }
          const b = this.billing
          const msg = b && this.state.messages.find((m) => m.id === b.id)
          if (b && msg?.billing) {
            this.patchMsg(b.id, { billing: { ...msg.billing, gwPrompt: ev.tokens.prompt, gwCompletion: ev.tokens.completion, gwCharged: BigInt(ev.u) - b.startU } })
          }
          if (ev.final) this.gatewayU = BigInt(ev.u)
          this.sync()
        },
        onReceipt: (bundle, checks) => {
          const b = this.billing
          if (!b) return
          const ok = checks.every((c) => c.ok !== false)
          this.patchMsg(b.id, { receipt: { bundle, ok } })
          this.log(ok ? 'info' : 'warn', `Receipt signed by the gateway · ${ok ? 'checks out' : 'does not check out'}`)
        },
        onCommit: (amount) => { this.log('commit', `Signed S = ${amount.toLocaleString()}`); this.sync() },
        onError: (e) => {
          if (e instanceof OverReportError) {
            const a = this.audited
            this.set({ audit: { own: a.own + e.counted.tokens, gateway: a.gateway + e.claimed.tokens, refused: { claimed: e.claimed.tokens, counted: e.counted.tokens } } })
            // the refused claim never reaches onMeter: put it on this answer's bill
            const b = this.billing
            const msg = b && this.state.messages.find((m) => m.id === b.id)
            if (b && msg?.billing) this.patchMsg(b.id, { billing: { ...msg.billing, gwCompletion: e.claimed.tokens, gwCharged: e.claimed.u - b.startU } })
            this.log('warn', `Gateway claimed ${e.claimed.tokens} tokens, client counted ${e.counted.tokens} · payment refused, closing`)
            return
          }
          this.log('warn', e.message)
        },
        // The SDK closes the channel itself when it catches an over-report.
        onSettled: (r) => {
          if (this.state.status === 'closed') return
          this.sync()
          this.set({ status: 'closed', closeTx: r.txHash, paid: r.paid, refunded: r.refunded, txCount: r.txHash ? 2 : 1 })
          void this.refreshBalance()
          this.log('tx', r.txHash ? `Settled · tx ${r.txHash.slice(0, 10)}… · refund ${r.refunded.toLocaleString()}` : 'Closed · nothing settled',
            this.state.mode === 'stellar' && r.txHash ? explorerUrl('tx', r.txHash) : undefined)
        },
      })
      client.paying = this.state.paying
      this.audited = { own: 0, gateway: 0 }
      this.gatewayU = 0n
      this.set({ audit: noAudit })
      this.log('info', `Deploying one-way-channel with ${depositXlm} ${unitOf(this.state)}…`)
      const l = await client.openSession({ deposit, asset: terms.code })
      this.client = client
      this.ai = new OpenAI({ baseURL: client.baseURL, apiKey: 'not-needed', fetch: client.fetch, dangerouslyAllowBrowser: true, maxRetries: 0 })
      // bill and show exactly what the gateway locked for this session
      const locked = this.state.models.map((m) => {
        const p = l.prices.get(m.id)
        return p ? { ...m, priceIn1k: p.in1k.toString(), priceOut1k: p.out1k.toString() } : m
      })
      this.set({ status: 'open', opening: undefined, channel: l.channel, deployTx: l.deployTx, deposit: l.deposit, txCount: 1, models: locked, W: l.window })
      this.selectModel(this.state.model)
      if (!pricing) this.log('info', `Paying in ${l.asset} at the live rate, locked for this session`)
      void this.refreshBalance()
      this.log('tx', `Channel deployed · tx ${l.deployTx.slice(0, 10)}…`, d.channelMode === 'stellar' ? explorerUrl('tx', l.deployTx) : undefined)
      this.log('info', `Session ${l.sessionId.slice(0, 12)}… registered`)
    } catch (e) {
      this.set({ status: 'none', opening: undefined })
      this.log('warn', `Open failed: ${walletError(e)}`)
    }
  }

  setPaying = (paying: boolean) => {
    this.set({ paying })
    const c = this.client
    if (c) c.paying = paying
    this.log(paying ? 'info' : 'warn', paying ? 'Client resumed signing' : 'Client stopped signing commitments')
    // Catch up on everything received while not paying, so a paused stream resumes.
    if (paying && c?.ledger && c.ledger.U > c.ledger.S) void c.sign(c.ledger.U).catch((e: unknown) => this.log('warn', (e as Error).message))
  }

  send = async (prompt: string) => {
    const s = this.state
    const ai = this.ai
    const l = this.client?.ledger
    if (s.status !== 'open' || s.busy || !ai || !l || !prompt.trim()) return
    const history = s.messages
      .filter((m) => m.status === 'done' && m.text)
      .map((m) => ({ role: m.role, content: m.text }))
    const userMsg: Message = { id: randomHex(8), role: 'user', text: prompt, status: 'done', promptTokens: 0, completionTokens: 0, cost: 0n }
    const id = randomHex(8)
    const msg: Message = {
      id, role: 'assistant', text: '', status: 'streaming', promptTokens: 0, completionTokens: 0, cost: 0n, model: s.model, agent: s.agent,
      billing: { in1k: s.priceIn1k, out1k: s.priceOut1k, gwPrompt: 0, gwCompletion: 0, gwCharged: 0n },
    }
    this.billing = { id, startU: this.gatewayU }
    const system = { role: 'system' as const, content: systemPrompt(agentById(s.agent), s.language, { model: modelName(s.model), priceIn1k: s.priceIn1k, priceOut1k: s.priceOut1k, unit: unitOf(s) }) }
    this.set((x) => ({ busy: true, messages: [...x.messages, userMsg, msg] }))

    const baseU = l.U
    const baseCompletion = l.completionTokens
    const basePrompt = l.promptTokens
    const ac = new AbortController()
    this.abort = ac
    let text = ''
    let lastDelta = Date.now()
    const stall = setInterval(() => {
      const cur = this.state.messages.find((m) => m.id === id)
      if (!cur || cur.status === 'done' || cur.status === 'aborted') return
      const unpaid = l.U - l.S
      const nearWindow = this.state.W > 0n && unpaid * 10n >= this.state.W * 8n
      if (Date.now() - lastDelta > STALL_MS && nearWindow && cur.status !== 'paused') {
        this.patchMsg(id, { status: 'paused', note: 'Credit window reached · waiting for payment' })
        this.log('warn', `Window full (U − S = ${unpaid.toLocaleString()}) · stream paused`)
      }
    }, 150)

    try {
      const stream = await ai.chat.completions.create(
        { model: s.model, stream: true, messages: [system, ...history, { role: 'user', content: prompt + languageReminder(s.language) }] },
        { signal: ac.signal },
      )
      let finish: string | null = null
      for await (const chunk of stream) {
        const c = chunk.choices[0]
        if (c?.delta?.content) {
          text += c.delta.content
          lastDelta = Date.now()
          this.patchMsg(id, {
            text, status: 'streaming', note: undefined,
            promptTokens: l.promptTokens - basePrompt,
            completionTokens: l.completionTokens - baseCompletion,
            cost: l.U - baseU,
          })
          this.sync()
        }
        if (c?.finish_reason) finish = c.finish_reason
      }
      this.sync()
      const done = { promptTokens: l.promptTokens - basePrompt, completionTokens: l.completionTokens - baseCompletion, cost: l.U - baseU }
      if (finish === FINISH_PAYMENT_REQUIRED) {
        this.patchMsg(id, { ...done, status: 'aborted', note: 'finish_reason: payment_required' })
        this.log('warn', 'Stream aborted · payment_required')
      } else if (finish === 'error') {
        // the gateway releases the prompt when nothing arrived, and bills only what was sent otherwise
        const note = text ? 'The model stopped with an error · billed for what arrived' : 'The model failed before answering · nothing charged'
        this.patchMsg(id, { ...done, status: 'aborted', note })
        this.log('warn', `${note} · try again or pick another model`)
      } else {
        this.patchMsg(id, { ...done, status: 'done', note: undefined })
      }
    } catch (e) {
      const err = e as Error & { cause?: Error }
      const msgText = err.cause?.message ?? err.message
      this.patchMsg(id, { status: 'aborted', note: msgText.slice(0, 80) })
      this.log('warn', msgText)
    } finally {
      clearInterval(stall)
      this.abort = null
      this.sync()
      this.set({ busy: false })
    }
  }

  close = async () => {
    const c = this.client
    if (!c || this.state.status !== 'open' || this.state.busy) return
    this.set({ status: 'closing' })
    const unpaid = (c.ledger?.U ?? 0n) - (c.ledger?.S ?? 0n)
    if (unpaid > 0n) this.log('info', `Signing the remaining ${unpaid.toLocaleString()} before close…`)
    this.log('info', 'Closing channel…')
    try {
      if (this.state.paying && c.ledger && c.ledger.U > c.ledger.S) await c.sign(c.ledger.U)
      // onSettled moves the console to closed and logs the settlement.
      await c.closeSession()
    } catch (e) {
      this.set({ status: 'open' })
      this.log('warn', `Close failed: ${(e as Error).message}`)
    }
  }
}

const maxOf = (xs: bigint[]) => xs.reduce((a, b) => (b > a ? b : a), 0n)

export const meter = new MeterStore()
export function useMeter() {
  return useSyncExternalStore(meter.subscribe, meter.get, meter.get)
}

/** The provider that serves a model: ollama, openrouter, claude, mock, or the gateway's single upstream. */
export function providerOf(m: Pick<ModelPrice, 'backend'>): string {
  return m.backend ?? 'default'
}
