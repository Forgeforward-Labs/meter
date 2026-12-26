/**
 * Which gateway the web app talks to. Kept apart from the console store so the landing
 * page can read stats without loading the SDK.
 *
 * The build-time default comes from VITE_METER_URL; a developer can switch to their own
 * gateway in the console, which is remembered in this browser.
 */
import { useSyncExternalStore } from 'react'
import { normalizeGatewayUrl } from '@meter/sdk/url'

const KEY = 'meter.gateway'

export const DEFAULT_GATEWAY_URL: string = normalizeGatewayUrl(import.meta.env.VITE_METER_URL ?? 'http://localhost:8787')

function load(): string {
  try {
    const saved = localStorage.getItem(KEY)
    return saved ? normalizeGatewayUrl(saved) : DEFAULT_GATEWAY_URL
  } catch {
    return DEFAULT_GATEWAY_URL
  }
}

let current = load()
const listeners = new Set<() => void>()

export function gatewayUrl(): string {
  return current
}

export function isDefaultGateway(url = current): boolean {
  return url === DEFAULT_GATEWAY_URL
}

/** What a developer types, with a scheme added when they left it out: http for this machine, https elsewhere. */
export function withScheme(input: string): string {
  const raw = input.trim()
  if (!raw || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return raw
  return /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(raw) ? `http://${raw}` : `https://${raw}`
}

/** Switch gateways; `null` goes back to the default. Throws TypeError for an address that isn't a gateway URL. */
export function setGatewayUrl(url: string | null): string {
  const next = url === null ? DEFAULT_GATEWAY_URL : normalizeGatewayUrl(withScheme(url))
  try {
    if (next === DEFAULT_GATEWAY_URL) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, next)
  } catch { /* storage unavailable: the switch lasts for this tab */ }
  if (next !== current) {
    current = next
    listeners.forEach((l) => l())
  }
  return next
}

/** Called after every gateway switch. */
export function subscribeGateway(l: () => void): () => void {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

export function useGatewayUrl(): string {
  return useSyncExternalStore(
    subscribeGateway,
    gatewayUrl,
  )
}
