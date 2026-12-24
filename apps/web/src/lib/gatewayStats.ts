import { useEffect, useState } from 'react'
import { GATEWAY_URL } from './gateway'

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
}

/** Polls the gateway; null while it is unreachable, so callers can fall back to an example. */
export function useGatewayStats(intervalMs = 2000): GatewayStats | null {
  const [stats, setStats] = useState<GatewayStats | null>(null)
  useEffect(() => {
    let stop = false
    let windowUnits: string | null = null
    const tick = async () => {
      try {
        if (!windowUnits) windowUnits = ((await (await fetch(`${GATEWAY_URL}/.well-known/meter`)).json()) as { window: string }).window
        const res = await fetch(`${GATEWAY_URL}/v1/stats`)
        if (!res.ok) throw new Error(String(res.status))
        const s = (await res.json()) as Omit<GatewayStats, 'window'>
        if (!stop) setStats({ ...s, window: windowUnits })
      } catch {
        if (!stop) setStats(null)
      }
    }
    void tick()
    const id = setInterval(() => { if (!document.hidden) void tick() }, intervalMs)
    return () => { stop = true; clearInterval(id) }
  }, [intervalMs])
  return stats
}
