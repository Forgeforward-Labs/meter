/**
 * Gateway operator view: money in and owed, usage by day and model, models and providers,
 * and recent sessions. Everything comes from the store, with live figures for sessions
 * in memory. Signatures and commitment keys are never included.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { MeterError, type OperatorOverview, type OperatorSession, type RevenueDay, type RevenueModel } from '@meter/protocol'
import type { ModelRegistry } from './models'
import type { SessionManager } from './sessions'
import type { Store } from './store'

export interface OperatorDeps {
  store: Store
  mgr: SessionManager
  models: ModelRegistry
  /** backend name serving a model id */
  backendOf: (model: string) => string
  base: Pick<OperatorOverview, 'payee' | 'network' | 'channelMode' | 'startedAt' | 'window' | 'windowTokens' | 'idleCloseMs' | 'overreportPct' | 'providers' | 'asset'>
  /**
   * The assets to show figures for (accepted, plus any an existing session holds), and the one
   * shown. Money in different assets is never added together: every total is for `shown` only.
   */
  assets?: { code: string; token: string }[]
  shown?: { code: string; token: string }
}

const byBigDesc = <T>(key: (x: T) => bigint) => (a: T, b: T) => (key(b) > key(a) ? 1 : key(b) < key(a) ? -1 : 0)

export function operatorOverview(d: OperatorDeps): OperatorOverview {
  let consumed = 0n, settled = 0n, pending = 0n, unsigned = 0n, openDeposits = 0n
  let open = 0, closed = 0
  const funders = new Set<string>()
  const token = d.shown?.token
  const ids = new Set<string>()
  for (const r of d.store.sessionLedger(token)) {
    ids.add(r.id)
    const rt = d.mgr.peek(r.id)
    const U = rt?.U ?? BigInt(r.consumed)
    const S = rt?.S ?? BigInt(r.signed)
    const status = rt?.status ?? r.status
    funders.add(r.funder)
    consumed += U
    if (status === 'closed') {
      closed++
      settled += BigInt(r.paid ?? '0')
    } else {
      open++
      pending += S
      unsigned += U > S ? U - S : 0n
      openDeposits += BigInt(r.deposit)
    }
  }

  let requests = 0, promptTokens = 0, completionTokens = 0
  const days = new Map<string, { requests: number; tokens: number; revenue: bigint }>()
  const models = new Map<string, { requests: number; prompt: number; completion: number; revenue: bigint }>()
  const perSession = new Map<string, { requests: number; tokens: number }>()
  for (const r of d.store.allRequests()) {
    if (token && !ids.has(r.session_id)) continue
    const cost = BigInt(r.cost)
    requests++
    promptTokens += r.prompt_tokens
    completionTokens += r.completion_tokens
    const day = new Date(r.ended_at).toISOString().slice(0, 10)
    const dd = days.get(day) ?? { requests: 0, tokens: 0, revenue: 0n }
    dd.requests++
    dd.tokens += r.prompt_tokens + r.completion_tokens
    dd.revenue += cost
    days.set(day, dd)
    const m = models.get(r.model) ?? { requests: 0, prompt: 0, completion: 0, revenue: 0n }
    m.requests++
    m.prompt += r.prompt_tokens
    m.completion += r.completion_tokens
    m.revenue += cost
    models.set(r.model, m)
    const s = perSession.get(r.session_id) ?? { requests: 0, tokens: 0 }
    s.requests++
    s.tokens += r.prompt_tokens + r.completion_tokens
    perSession.set(r.session_id, s)
  }

  const byDay: RevenueDay[] = [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, x]) => ({ day, requests: x.requests, tokens: x.tokens, revenue: x.revenue.toString() }))
  const byModel: RevenueModel[] = [...models]
    .sort(byBigDesc(([, m]) => m.revenue))
    .map(([model, m]) => ({ model, backend: d.backendOf(model), requests: m.requests, promptTokens: m.prompt, completionTokens: m.completion, revenue: m.revenue.toString() }))

  const sessions: OperatorSession[] = d.store.recentSessions(100, token).map((row) => {
    const rt = d.mgr.peek(row.id)
    const u = perSession.get(row.id)
    return {
      sessionId: row.id,
      channel: row.channel,
      funder: row.funder,
      status: rt?.status ?? row.status,
      deposit: row.deposit,
      consumed: (rt?.U ?? BigInt(row.consumed)).toString(),
      signed: (rt?.S ?? BigInt(row.signed)).toString(),
      paid: row.paid,
      refunded: row.refunded,
      closeTx: row.close_tx,
      createdAt: row.created_at,
      lastActivityAt: rt?.lastActivity ?? row.last_activity_at,
      requests: u?.requests ?? 0,
      tokens: (u?.tokens ?? 0) + (rt?.streamingTokens ?? 0),
      streaming: (rt?.activeStreams ?? 0) > 0,
    }
  })

  return {
    ...d.base,
    ...(d.assets && d.assets.length > 1 && d.shown ? { assets: d.assets, shown: d.shown.code } : {}),
    totals: {
      sessions: open + closed,
      openSessions: open,
      funders: funders.size,
      requests,
      promptTokens,
      completionTokens,
      consumed: consumed.toString(),
      settled: settled.toString(),
      pending: pending.toString(),
      unsigned: unsigned.toString(),
      openDeposits: openDeposits.toString(),
      transactions: open + closed + closed,
    },
    byDay,
    byModel,
    models: d.models.all().map((m) => ({
      id: m.id,
      backend: d.backendOf(m.id),
      enabled: m.enabled,
      priceIn1k: m.priceIn1k.toString(),
      priceOut1k: m.priceOut1k.toString(),
      configPriceIn1k: m.config.priceIn1k.toString(),
      configPriceOut1k: m.config.priceOut1k.toString(),
      overridden: m.overridden,
    })),
    sessions,
  }
}

/**
 * Checks `Authorization: Bearer <ADMIN_TOKEN>` in constant time. With no ADMIN_TOKEN set
 * the operator API is off.
 */
export function adminGuard(token: string | undefined) {
  const want = token ? createHash('sha256').update(token).digest() : null
  return (header: string | undefined): void => {
    if (!want) throw new MeterError('forbidden', 'the operator dashboard is off: set ADMIN_TOKEN on the gateway')
    const got = header?.match(/^Bearer\s+(\S+)$/i)?.[1]
    if (!got || !timingSafeEqual(want, createHash('sha256').update(got).digest())) throw new MeterError('unauthorized', 'wrong admin token')
  }
}
