import { useEffect, useState } from 'react'
import { assetOf, type Discovery } from '@meter/protocol'
import { useGatewayUrl } from './gateway'

/** GET /v1/stats: real totals from the gateway's database, and its most recent session. */
export interface GatewayStats {
  channelMode: 'local' | 'stellar'
  sessions: number
  closedSessions: number
  tokens: number
  commitments: number
  consumed: string
  transactions: number
  latest: {
    tokens: number
    consumed: string
    signed: string
    deposit: string
    status: string
    streaming: boolean
    transactions: number
    lastActivityAt: number
  } | null
  /** credit window W in base units, from discovery */
  window: string
  /** tokens between signed commitments, from discovery */
  meterInterval: number
  /** what the gateway bills in (XLM or USDC), from discovery */
  unit: string
}

/** Polls the gateway; null while it is unreachable, so callers can fall back to an example. */
export function useGatewayStats(intervalMs = 2000): GatewayStats | null {
  const url = useGatewayUrl()
  // Keyed by gateway, so a switch never shows the previous gateway's numbers.
  const [entry, setEntry] = useState<{ url: string; stats: GatewayStats | null }>({ url, stats: null })
  useEffect(() => {
    const setStats = (stats: GatewayStats | null) => setEntry({ url, stats })
    let stop = false
    let discovery: Pick<GatewayStats, 'window' | 'meterInterval' | 'unit'> | null = null
    const tick = async () => {
      try {
        if (!discovery) {
          const d = (await (await fetch(`${url}/.well-known/meter`)).json()) as Pick<Discovery, 'window' | 'meterInterval' | 'asset'>
          discovery = { window: d.window, meterInterval: d.meterInterval, unit: assetOf(d).code }
        }
        const res = await fetch(`${url}/v1/stats`)
        if (!res.ok) throw new Error(String(res.status))
        const s = (await res.json()) as Omit<GatewayStats, 'window' | 'meterInterval' | 'unit'>
        if (!stop) setStats({ ...s, ...discovery })
      } catch {
        if (!stop) setStats(null)
      }
    }
    void tick()
    const id = setInterval(() => { if (!document.hidden) void tick() }, intervalMs)
    return () => { stop = true; clearInterval(id) }
  }, [url, intervalMs])
  return entry.url === url ? entry.stats : null
}
