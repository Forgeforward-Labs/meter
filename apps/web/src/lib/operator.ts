/**
 * Operator dashboard state: the admin token for the selected gateway (kept in this tab's
 * sessionStorage), the overview from `GET /v1/admin/overview`, the payee's balance, and
 * the operator's actions. All money is bigint base units or decimal strings of them.
 */
import { useSyncExternalStore } from 'react'
import { parseAsset, XLM, isNative, type ModelUpdate, type NetworkId, type OperatorOverview } from '@meter/protocol'
import { assetHolding } from '@meter/sdk'
import { gatewayUrl, subscribeGateway } from './gateway'
import { xlmBalance } from './wallet'

export interface OpState {
  gatewayUrl: string
  token: string | null
  overview: OperatorOverview | null
  /** the asset whose figures are shown, when the gateway has several; '' = its pricing asset */
  asset: string
  /** payee balance in the gateway's asset (XLM or USDC), base units; null = not on the network; undefined = not loaded */
  balance?: bigint | null
  /** what is in progress, for button spinners */
  busy: null | 'connect' | 'refresh' | 'idle' | 'dishonest' | `close:${string}` | `model:${string}`
  error: string | null
  /** a short confirmation of the last action */
  notice: string | null
  updatedAt: number | null
}

const tokenKey = (gw: string) => `meter.admin:${gw}`
function savedToken(gw: string): string | null {
  try { return sessionStorage.getItem(tokenKey(gw)) } catch { return null }
}

async function apiError(res: Response): Promise<Error> {
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
  return new Error(body?.error?.message ?? `${res.status} ${res.statusText}`)
}

class OperatorStore {
  state: OpState
  private listeners = new Set<() => void>()
  private poll: ReturnType<typeof setInterval> | null = null

  constructor() {
    const gw = gatewayUrl()
    this.state = { gatewayUrl: gw, token: savedToken(gw), overview: null, asset: '', busy: null, error: null, notice: null, updatedAt: null }
    subscribeGateway(() => {
      const next = gatewayUrl()
      this.set({ gatewayUrl: next, token: savedToken(next), overview: null, asset: '', balance: undefined, error: null, notice: null })
      if (this.poll && this.state.token) void this.refresh()
    })
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => { this.listeners.delete(l) }
  }
  get = () => this.state
  private set(p: Partial<OpState>) {
    this.state = { ...this.state, ...p }
    this.listeners.forEach((l) => l())
  }

  start = () => {
    this.poll ??= setInterval(() => { if (!document.hidden && this.state.token && !this.state.busy) void this.refresh(true) }, 5000)
    if (this.state.token) void this.refresh()
  }

  stop = () => {
    if (this.poll) clearInterval(this.poll)
    this.poll = null
  }

  clearMessages = () => this.set({ error: null, notice: null })

  private call(path: string, init: RequestInit = {}, token = this.state.token): Promise<Response> {
    return fetch(`${this.state.gatewayUrl}/v1/admin${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...init.headers, authorization: `Bearer ${token ?? ''}` },
    })
  }

  /** Check the token against the gateway, then keep it for this tab. */
  connect = async (token: string) => {
    const t = token.trim()
    if (!t || this.state.busy) return
    this.set({ busy: 'connect', error: null })
    try {
      const res = await this.call(this.overviewPath(), {}, t)
      if (!res.ok) throw await apiError(res)
      try { sessionStorage.setItem(tokenKey(this.state.gatewayUrl), t) } catch { /* storage unavailable */ }
      this.set({ token: t, overview: (await res.json()) as OperatorOverview, updatedAt: Date.now() })
      void this.loadBalance()
    } catch (e) {
      this.set({ error: (e as Error).message === 'Failed to fetch' ? `No answer from ${this.state.gatewayUrl}` : (e as Error).message })
    } finally {
      this.set({ busy: null })
    }
  }

  signOut = () => {
    try { sessionStorage.removeItem(tokenKey(this.state.gatewayUrl)) } catch { /* storage unavailable */ }
    this.set({ token: null, overview: null, balance: undefined, updatedAt: null })
  }

  private overviewPath(): string {
    return this.state.asset ? `/overview?asset=${encodeURIComponent(this.state.asset)}` : '/overview'
  }

  /** Show another asset's figures: totals in different assets are never added together. */
  setAsset = (code: string) => {
    this.set({ asset: code, balance: undefined })
    void this.refresh()
  }

  refresh = async (quiet = false) => {
    if (!this.state.token) return
    if (!quiet) this.set({ busy: this.state.busy ?? 'refresh' })
    try {
      const res = await this.call(this.overviewPath())
      if (res.status === 401 || res.status === 403) {
        const e = await apiError(res)
        this.signOut()
        this.set({ error: e.message })
        return
      }
      if (!res.ok) throw await apiError(res)
      this.set({ overview: (await res.json()) as OperatorOverview, updatedAt: Date.now() })
      if (!quiet || this.state.balance === undefined) void this.loadBalance()
    } catch (e) {
      if (!quiet) this.set({ error: (e as Error).message })
    } finally {
      if (!quiet && this.state.busy === 'refresh') this.set({ busy: null })
    }
  }

  private async loadBalance() {
    const o = this.state.overview
    if (!o || o.channelMode !== 'stellar') return
    try {
      const network = o.network as NetworkId
      let asset = o.asset ?? XLM
      if (o.shown && o.shown !== asset.code) {
        try {
          asset = parseAsset(o.shown, network)
        } catch {
          return // an asset held by old sessions only, with no known issuer: no balance to show
        }
      }
      // the payee's balance in what it earns: XLM, or the asset (USDC) when the gateway bills in one
      if (isNative(asset)) this.set({ balance: await xlmBalance(o.payee, network) })
      else {
        const h = await assetHolding(o.payee, asset, network)
        this.set({ balance: h.exists ? h.balance : null })
      }
    } catch {
      /* Horizon unreachable: keep what we had */
    }
  }

  private async act(busy: OpState['busy'], run: () => Promise<Response>, done: (body: unknown) => string) {
    if (this.state.busy) return
    this.set({ busy, error: null, notice: null })
    try {
      const res = await run()
      if (!res.ok) throw await apiError(res)
      const notice = done(await res.json())
      await this.refresh(true)
      void this.loadBalance()
      this.set({ notice })
    } catch (e) {
      this.set({ error: (e as Error).message })
    } finally {
      this.set({ busy: null })
    }
  }

  close = (sessionId: string) =>
    this.act(`close:${sessionId}`, () => this.call(`/sessions/${encodeURIComponent(sessionId)}/close`, { method: 'POST' }), (b) => {
      const r = b as { txHash: string | null }
      return r.txHash ? `Settled ${sessionId.slice(0, 12)}…` : `Closed ${sessionId.slice(0, 12)}… with nothing signed`
    })

  closeIdle = (idleMs: number) =>
    this.act('idle', () => this.call('/close-idle', { method: 'POST', body: JSON.stringify({ idleMs }) }), (b) => {
      const n = (b as { closed: number }).closed
      return n === 0 ? 'No idle channels to close' : `Closed ${n} idle channel${n === 1 ? '' : 's'}`
    })

  /** Dishonest-gateway demo: over-report completion tokens on new requests by `pct` (0 = honest). */
  setDishonest = (pct: number) =>
    this.act('dishonest', () => this.call('/dishonest', { method: 'POST', body: JSON.stringify({ pct }) }), () =>
      pct > 0 ? `Dishonest demo on: new answers over-report by ${pct}%` : 'Dishonest demo off: the gateway reports honestly',
    )

  updateModel = (u: ModelUpdate) =>
    this.act(`model:${u.model}`, () => this.call('/models', { method: 'POST', body: JSON.stringify(u) }), () =>
      u.reset ? `${u.model}: back to the configured prices` : u.enabled === false ? `${u.model} paused` : u.enabled === true ? `${u.model} serving again` : `${u.model}: new prices apply to new sessions`,
    )
}

export const operator = new OperatorStore()

export function useOperator(): OpState {
  return useSyncExternalStore(operator.subscribe, operator.get)
}
