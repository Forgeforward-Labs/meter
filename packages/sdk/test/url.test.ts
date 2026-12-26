import { describe, expect, it } from 'vitest'
import { MeterClient, isGatewayCompletions, normalizeGatewayUrl, type ChannelOpener } from '../src'

const opener: ChannelOpener = { open: async () => ({ channel: 'C', txHash: 'h' }) }
const guard = { budget: 1n, maxPriceOut1k: 1n, payees: [] }

describe('gateway URL', () => {
  it('normalizes the forms developers pass', () => {
    expect(normalizeGatewayUrl('http://localhost:8787')).toBe('http://localhost:8787')
    expect(normalizeGatewayUrl('http://localhost:8787/')).toBe('http://localhost:8787')
    expect(normalizeGatewayUrl('https://meter.example.com/v1')).toBe('https://meter.example.com')
    expect(normalizeGatewayUrl(' https://Meter.Example.com/v1/ ')).toBe('https://meter.example.com')
    expect(normalizeGatewayUrl('https://example.com/meter/v1')).toBe('https://example.com/meter')
    expect(normalizeGatewayUrl('https://example.com:9443/meter/')).toBe('https://example.com:9443/meter')
  })

  it('rejects addresses that are not a gateway URL', () => {
    expect(() => normalizeGatewayUrl('localhost:8787')).toThrow(/needs http:\/\/ or https:\/\//)
    expect(() => normalizeGatewayUrl('meter.example.com')).toThrow(TypeError)
    expect(() => normalizeGatewayUrl('ftp://meter.example.com')).toThrow(/http or https/)
    expect(() => normalizeGatewayUrl('https://meter.example.com/?key=1')).toThrow(/query/)
  })

  it('matches only the gateway chat completions endpoint', () => {
    const gw = 'https://example.com/meter'
    expect(isGatewayCompletions('https://example.com/meter/v1/chat/completions', gw)).toBe(true)
    expect(isGatewayCompletions('https://example.com/v1/chat/completions', gw)).toBe(false)
    expect(isGatewayCompletions('https://api.openai.com/v1/chat/completions', 'https://meter.example.com')).toBe(false)
    expect(isGatewayCompletions('https://meter.example.com.evil.test/v1/chat/completions', 'https://meter.example.com')).toBe(false)
    expect(isGatewayCompletions('https://meter.example.com/v1/models', 'https://meter.example.com')).toBe(false)
  })

  it('exposes baseURL for the OpenAI SDK', () => {
    const m = new MeterClient({ gatewayUrl: 'https://meter.example.com/v1/', opener, guard })
    expect(m.gatewayUrl).toBe('https://meter.example.com')
    expect(m.baseURL).toBe('https://meter.example.com/v1')
  })

  it('passes requests to other hosts through without a session or payment', async () => {
    const seen: { url: string; headers: Headers }[] = []
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), headers: new Headers(init?.headers) })
      return new Response('{}', { status: 200 })
    }) as typeof fetch
    const m = new MeterClient({ gatewayUrl: 'https://meter.example.com', opener, guard, fetch: f })
    // No session is open: a metered request would throw, a passed-through one must not.
    const res = await m.fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{"model":"x","messages":[]}' })
    expect(res.status).toBe(200)
    expect(seen).toHaveLength(1)
    expect([...seen[0]!.headers.keys()].some((k) => k.startsWith('x-meter'))).toBe(false)
    await expect(m.fetch('https://meter.example.com/v1/chat/completions', { method: 'POST', body: '{}' })).rejects.toThrow(/no open session/)
  })
})
