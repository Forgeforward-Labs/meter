/**
 * Turns whatever a developer passes as the gateway address into one canonical form:
 * `https://host[:port][/prefix]`, with no trailing slash and no trailing `/v1`.
 * Accepts the OpenAI-style base URL (`.../v1`) too, and keeps a path prefix for a
 * gateway mounted behind a reverse proxy (`https://example.com/meter`).
 */
export function normalizeGatewayUrl(input: string): string {
  const raw = input.trim()
  if (raw && !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) throw new TypeError(`gatewayUrl needs http:// or https://, such as https://${raw.replace(/^\/+/, '')}`)
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new TypeError('gatewayUrl must be an absolute http(s) URL, such as https://meter.example.com')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new TypeError(`gatewayUrl must use http or https, not ${u.protocol}`)
  if (u.search || u.hash) throw new TypeError('gatewayUrl must not have a query string or fragment')
  const path = u.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')
  return `${u.origin}${path}`
}

/** Resolves a request URL the way fetch would; null when it can't be resolved. */
function resolve(url: string): URL | null {
  try {
    return new URL(url, (globalThis as { location?: { href?: string } }).location?.href)
  } catch {
    return null
  }
}

/** True when `url` is this gateway's chat completions endpoint (the one Meter charges for). */
export function isGatewayCompletions(url: string, gatewayUrl: string): boolean {
  const target = resolve(url)
  if (!target) return false
  const gw = new URL(gatewayUrl)
  return target.origin === gw.origin && target.pathname.replace(/\/+$/, '') === `${gw.pathname.replace(/\/+$/, '')}/v1/chat/completions`
}
