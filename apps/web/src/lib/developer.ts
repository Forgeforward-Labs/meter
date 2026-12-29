/**
 * Developer dashboard state: the connected wallet, its sign-in with the gateway (SEP-10:
 * the wallet signs a challenge transaction that is never submitted), and what that wallet
 * has spent here. Reads `GET /v1/me`; closes channels with `POST /v1/me/sessions/:id/close`.
 *
 * The token lives in sessionStorage, per gateway and account, and expires after an hour.
 * All money is bigint base units or decimal strings of them.
 */
import { useSyncExternalStore } from 'react'
import { fromBaseUnits, type AuthChallenge, type AuthToken, type DeveloperOverview, type Discovery } from '@meter/protocol'
import { findFundedChannels, friendbot, startRefund, withdrawRefund, type ChannelOnChain } from '@meter/sdk'
import { gatewayUrl, subscribeGateway } from './gateway'
import { connectWallet, disconnectWallet, rememberedWallet, walletError, walletSigner, xlmBalance, type ConnectedWallet } from './wallet'

export interface DevState {
  gatewayUrl: string
  gateway: 'connecting' | 'online' | 'offline'
  discovery: Discovery | null
  wallet: ConnectedWallet | null
  /** native XLM in base units; null = account not on the network yet; undefined = not loaded */
  balance?: bigint | null
  token: AuthToken | null
  overview: DeveloperOverview | null
  /** the asset whose figures are shown, when the gateway has several; '' = its pricing asset */
  asset: string
  /**
   * Channels this wallet funded that still hold a deposit, read from the chain (not the
   * gateway): null = not looked yet. The funder can recover any of them alone.
   */
  recovery: { channels: ChannelOnChain[] | null; loading: boolean; error: string | null; checkedAt: number | null }
  /** what is in progress, for button spinners */
  busy: null | 'connect' | 'sign-in' | 'refresh' | 'fund' | `close:${string}` | `refund:${string}` | `withdraw:${string}`
  error: string | null
  /** last successful refresh, ms */
  updatedAt: number | null
}

const NO_RECOVERY: DevState['recovery'] = { channels: null, loading: false, error: null, checkedAt: null }

const tokenKey = (gw: string, account: string) => `meter.auth:${gw}:${account}`

function savedToken(gw: string, account: string | undefined): AuthToken | null {
  if (!account) return null
  try {
    const t = JSON.parse(sessionStorage.getItem(tokenKey(gw, account)) ?? 'null') as AuthToken | null
    return t && t.expiresAt > Date.now() + 30_000 ? t : null
  } catch {
    return null
  }
}

async function apiError(res: Response): Promise<Error> {
  const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null
  const e = new Error(body?.error?.message ?? `${res.status} ${res.statusText}`)
  ;(e as Error & { code?: string }).code = body?.error?.code
  return e
}

class DeveloperStore {
  state: DevState
  private listeners = new Set<() => void>()
  private poll: ReturnType<typeof setInterval> | null = null
  private started = false

  constructor() {
    const gw = gatewayUrl()
    const wallet = rememberedWallet()
    this.state = { gatewayUrl: gw, gateway: 'connecting', discovery: null, wallet, token: savedToken(gw, wallet?.address), overview: null, asset: '', recovery: NO_RECOVERY, busy: null, error: null, updatedAt: null }
    subscribeGateway(() => void this.switchGateway())
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => { this.listeners.delete(l) }
  }
  get = () => this.state
  private set(p: Partial<DevState>) {
    this.state = { ...this.state, ...p }
    this.listeners.forEach((l) => l())
  }

  /** Called when the page mounts: discover the gateway, load what we can, start polling. */
  start = async () => {
    if (!this.started) {
      this.started = true
      this.poll = setInterval(() => { if (!document.hidden && this.state.token) void this.refresh(true) }, 5000)
    }
    await this.discover()
  }

  stop = () => {
    if (this.poll) clearInterval(this.poll)
    this.poll = null
    this.started = false
  }

  private async switchGateway() {
    const gw = gatewayUrl()
    this.set({ gatewayUrl: gw, discovery: null, overview: null, asset: '', token: savedToken(gw, this.state.wallet?.address), gateway: 'connecting', error: null })
    if (this.started) await this.discover()
  }

  private async discover() {
    const gw = this.state.gatewayUrl
    try {
      const res = await fetch(`${gw}/.well-known/meter`)
      if (!res.ok) throw new Error(String(res.status))
      const d = (await res.json()) as Discovery
      if (gw !== this.state.gatewayUrl) return
      this.set({ discovery: d, gateway: 'online' })
      void this.loadBalance()
      void this.loadRecovery()
      if (this.state.token) await this.refresh()
    } catch {
      if (gw === this.state.gatewayUrl) this.set({ gateway: 'offline' })
      // the chain does not need the gateway: recovery still works while it is down
      void this.loadRecovery()
    }
  }

  private async loadBalance() {
    const { wallet, discovery } = this.state
    if (!wallet || !discovery) return
    try {
      this.set({ balance: await xlmBalance(wallet.address, discovery.network) })
    } catch {
      /* Horizon unreachable: leave the balance as it was */
    }
  }

  connect = async () => {
    const d = this.state.discovery
    if (!d || this.state.busy) return
    this.set({ busy: 'connect', error: null })
    try {
      const wallet = await connectWallet(d.network)
      this.set({ wallet, balance: undefined, overview: null, recovery: NO_RECOVERY, token: savedToken(this.state.gatewayUrl, wallet.address) })
      void this.loadBalance()
      void this.loadRecovery()
      if (this.state.token) await this.refresh()
    } catch (e) {
      const msg = walletError(e)
      if (!/closed|no wallet/i.test(msg)) this.set({ error: msg })
    } finally {
      this.set({ busy: null })
    }
  }

  disconnect = async () => {
    this.signOut()
    await disconnectWallet()
    this.set({ wallet: null, balance: undefined, recovery: NO_RECOVERY })
  }

  /** SEP-10: fetch a challenge, have the wallet sign it (nothing is submitted), trade it for a token. */
  signIn = async () => {
    const { wallet, discovery, gatewayUrl: gw } = this.state
    if (!wallet || !discovery || this.state.busy) return
    this.set({ busy: 'sign-in', error: null })
    try {
      const cr = await fetch(`${gw}/v1/auth?account=${encodeURIComponent(wallet.address)}`)
      if (!cr.ok) throw await apiError(cr)
      const ch = (await cr.json()) as AuthChallenge
      const signed = await walletSigner(wallet.address, discovery.network).signTransaction(ch.transaction, ch.networkPassphrase)
      const res = await fetch(`${gw}/v1/auth`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ transaction: signed }) })
      if (!res.ok) throw await apiError(res)
      const token = (await res.json()) as AuthToken
      if (token.account !== wallet.address) throw new Error('the gateway signed in a different account')
      try { sessionStorage.setItem(tokenKey(gw, wallet.address), JSON.stringify(token)) } catch { /* storage unavailable */ }
      this.set({ token })
      await this.refresh()
    } catch (e) {
      this.set({ error: walletError(e) })
    } finally {
      this.set({ busy: null })
    }
  }

  clearError = () => this.set({ error: null })

  signOut = () => {
    const { wallet, gatewayUrl: gw } = this.state
    if (wallet) try { sessionStorage.removeItem(tokenKey(gw, wallet.address)) } catch { /* storage unavailable */ }
    this.set({ token: null, overview: null, updatedAt: null })
  }

  private authed(path: string, init: RequestInit = {}): Promise<Response> {
    return fetch(`${this.state.gatewayUrl}${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${this.state.token?.token ?? ''}` } })
  }

  /** Show another asset's figures: totals in different assets are never added together. */
  setAsset = (code: string) => {
    this.set({ asset: code })
    void this.refresh()
  }

  refresh = async (quiet = false) => {
    if (!this.state.token) return
    if (!quiet) this.set({ busy: this.state.busy ?? 'refresh' })
    try {
      const res = await this.authed(this.state.asset ? `/v1/me?asset=${encodeURIComponent(this.state.asset)}` : '/v1/me')
      if (res.status === 401) {
        this.signOut()
        this.set({ error: 'Your sign-in expired. Sign in again.' })
        return
      }
      if (!res.ok) throw await apiError(res)
      this.set({ overview: (await res.json()) as DeveloperOverview, updatedAt: Date.now(), gateway: 'online' })
      if (!quiet) void this.loadBalance()
    } catch (e) {
      if (!quiet) this.set({ error: (e as Error).message })
    } finally {
      if (!quiet && this.state.busy === 'refresh') this.set({ busy: null })
    }
  }

  /** Settle one of this wallet's open channels now: the gateway is paid what was signed, the rest returns to the wallet. */
  close = async (sessionId: string) => {
    if (this.state.busy) return
    this.set({ busy: `close:${sessionId}`, error: null })
    try {
      const res = await this.authed(`/v1/me/sessions/${encodeURIComponent(sessionId)}/close`, { method: 'POST' })
      if (!res.ok) throw await apiError(res)
      await this.refresh(true)
      void this.loadBalance()
    } catch (e) {
      this.set({ error: `Close failed: ${(e as Error).message}` })
    } finally {
      this.set({ busy: null })
    }
  }

  private get network() {
    return this.state.discovery?.network ?? 'stellar:testnet'
  }

  /** Look up, on-chain, every Meter channel this wallet funded that still holds a deposit. */
  loadRecovery = async () => {
    const wallet = this.state.wallet
    if (!wallet || this.state.recovery.loading) return
    this.set({ recovery: { ...this.state.recovery, loading: true, error: null } })
    try {
      const channels = await findFundedChannels(wallet.address, this.network, { wasmHash: this.state.discovery?.channelWasmHash ?? null })
      if (this.state.wallet?.address !== wallet.address) return
      this.set({ recovery: { channels, loading: false, error: null, checkedAt: Date.now() } })
    } catch (e) {
      this.set({ recovery: { ...this.state.recovery, loading: false, error: `Could not read your channels from the chain: ${(e as Error).message}` } })
    }
  }

  /** Funder's way out, step 1: start the channel's refund waiting period (close_start). */
  startRefund = async (channel: string) => this.funderTx(`refund:${channel}`, () => startRefund(channel, walletSigner(this.state.wallet!.address, this.network), this.network))

  /** Step 2, once the waiting period has passed: move what the channel holds back to the wallet. */
  withdraw = async (channel: string) => this.funderTx(`withdraw:${channel}`, () => withdrawRefund(channel, walletSigner(this.state.wallet!.address, this.network), this.network))

  private async funderTx(busy: DevState['busy'], run: () => Promise<unknown>) {
    if (!this.state.wallet || this.state.busy) return
    this.set({ busy, error: null })
    try {
      await run()
      await this.loadRecovery()
      void this.loadBalance()
    } catch (e) {
      const msg = walletError(e)
      this.set({ error: /#3\b|RefundWaitingPeriodNotElapsed/.test(msg) ? 'The refund waiting period has not passed yet.' : msg })
    } finally {
      this.set({ busy: null })
    }
  }

  /** Testnet only: top the wallet up with Friendbot (creates the account if it is new). */
  fund = async () => {
    const { wallet, discovery } = this.state
    if (!wallet || discovery?.network !== 'stellar:testnet' || this.state.busy) return
    this.set({ busy: 'fund', error: null })
    try {
      await friendbot(wallet.address)
      await this.loadBalance()
    } catch (e) {
      this.set({ error: (e as Error).message })
    } finally {
      this.set({ busy: null })
    }
  }
}

export const developer = new DeveloperStore()

export function useDeveloper(): DevState {
  return useSyncExternalStore(developer.subscribe, developer.get)
}

/** Usage as CSV, one row per session, for spreadsheets. Amounts in the gateway's asset (XLM or USDC), exact (no floats). */
export function usageCsv(o: DeveloperOverview, unit = 'XLM'): string {
  const u = unit.toLowerCase()
  const xlm = (s: string | null) => (s === null ? '' : fromBaseUnits(BigInt(s)))
  const rows = [
    ['session', 'channel', 'status', 'opened', 'last_activity', 'models', 'requests', 'prompt_tokens', 'completion_tokens', `deposit_${u}`, `spent_${u}`, `paid_${u}`, `refunded_${u}`, 'close_tx'],
    ...o.sessions.map((s) => [
      s.sessionId, s.channel, s.status, new Date(s.createdAt).toISOString(), new Date(s.lastActivityAt).toISOString(), s.models.join(' '),
      String(s.requests), String(s.promptTokens), String(s.completionTokens), xlm(s.deposit), xlm(s.consumed), xlm(s.paid), xlm(s.refunded), s.closeTx ?? '',
    ]),
  ]
  return rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n')
}
