import { describe, expect, it } from 'vitest'
import OpenAI from 'openai'
import { convert, costOf, countPromptTokens, type Discovery } from '@meter/protocol'
import { FixedRates, LiveRates, conservativeRate, quote } from '../src/rates'
import { GW, MODEL, makeClient, makeGateway } from './harness'

// 1 XLM is worth 0.1 USDC: 10 USDC (1e8 base units) sell for 100 XLM (1e9)
const RATE = { num: '100000000', den: '1000000000' }
// priced in XLM on purpose (ASSET set): the override of the USDC default
const twoAssets = (rates = new FixedRates({ USDC: RATE })) => makeGateway({ ASSETS: 'XLM,USDC', ASSET: 'XLM', WINDOW_TOKENS: '256', METER_INTERVAL: '32' }, { rates })
const discover = async (gw: ReturnType<typeof makeGateway>) => (await (await gw.fetch(`${GW}/.well-known/meter`)).json()) as Discovery

describe('several assets', () => {
  it('prices in USDC by default when it is accepted, and converts XLM', async () => {
    // 1 USDC buys 10 XLM: 10 XLM base units per USDC base unit
    const gw = makeGateway({ ASSETS: 'XLM,USDC', WINDOW_TOKENS: '256', METER_INTERVAL: '32' }, { rates: new FixedRates({ XLM: { num: '10', den: '1' } }) })
    expect(gw.cfg.ASSET.code).toBe('USDC')
    const d = await discover(gw)
    expect(d.asset?.code).toBe('USDC')
    expect(d.token).toBe(d.assets![0]!.token)
    const [usdc, xlm] = d.assets!
    expect(usdc!.code).toBe('USDC')
    expect(usdc!.models[0]!.priceOut1k).toBe('20000') // the configured price, in USDC base units
    expect(xlm!.code).toBe('XLM')
    expect(xlm!.models[0]!.priceOut1k).toBe('200000')
    const l = await makeClient(gw, { guard: { budget: 100_000_000n, maxPriceOut1k: 500_000n, payees: [gw.payee] } }).openSession({ deposit: 100_000_000n, asset: 'XLM' })
    expect(l.prices.get(MODEL)).toEqual({ in1k: 50_000n, out1k: 200_000n })
    // the default pay-in is the pricing asset
    expect((await makeClient(gw).openSession({ deposit: 10_000_000n })).asset).toBe('USDC')
  })

  it('discovery lists each accepted asset with its prices, window and minimum in that asset', async () => {
    const d = await discover(twoAssets())
    expect(d.assets?.map((a) => a.code)).toEqual(['XLM', 'USDC'])
    const [xlm, usdc] = d.assets!
    expect(xlm!.token).toBe(d.token)
    expect(xlm!.models[0]!.priceOut1k).toBe('20000')
    expect(usdc!.rate).toMatchObject(RATE)
    // 20,000 base units of XLM at 0.1 USDC per XLM
    expect(usdc!.models[0]!.priceOut1k).toBe(convert(20_000n, RATE).toString())
    expect(usdc!.models[0]!.priceOut1k).toBe('2000')
    expect(BigInt(usdc!.minDeposit)).toBe(convert(1_000_000n, RATE))
    expect(BigInt(usdc!.window)).toBe(512n) // 256 tokens at 2,000 per 1k
  })

  it('a USDC session is billed at the converted prices, locked when it opens', async () => {
    const rates = new FixedRates({ USDC: RATE })
    const gw = twoAssets(rates)
    const client = makeClient(gw)
    const l = await client.openSession({ deposit: 10_000_000n, asset: 'USDC' })
    expect(l.asset).toBe('USDC')
    expect(l.prices.get(MODEL)).toEqual({ in1k: 500n, out1k: 2000n })
    // the rate moves after the open: this session keeps its prices
    ;(rates as unknown as { rates: Record<string, typeof RATE> }).rates.USDC = { num: '1', den: '1' }
    const ai = new OpenAI({ baseURL: client.baseURL, apiKey: 'x', fetch: client.fetch, maxRetries: 0 })
    const q = 'what is a channel?'
    const s = await ai.chat.completions.create({ model: MODEL, stream: true, messages: [{ role: 'user', content: q }] })
    for await (const c of s) void c
    const rows = gw.store.db.prepare('SELECT * FROM requests').all() as { prompt_tokens: number; completion_tokens: number }[]
    const expected = costOf(rows[0]!.prompt_tokens, 500n) + costOf(rows[0]!.completion_tokens, 2000n)
    expect(rows[0]!.prompt_tokens).toBe(countPromptTokens([{ role: 'user', content: q }]))
    expect(gw.mgr.get(l.sessionId).U).toBe(expected)
    expect(l.U).toBe(expected)
    const settled = await client.closeSession()
    expect(settled.paid).toBe(l.S)
  })

  it('the pricing asset is the default, and an XLM session keeps the configured prices', async () => {
    const client = makeClient(twoAssets())
    const l = await client.openSession({ deposit: 10_000_000n })
    expect(l.asset).toBe('XLM')
    expect(l.prices.get(MODEL)).toEqual({ in1k: 5000n, out1k: 20000n })
  })

  it('refuses an asset with no fresh rate, and a token it does not accept', async () => {
    const gw = twoAssets(new FixedRates({}))
    const d = await discover(gw)
    expect(d.assets![1]).toMatchObject({ code: 'USDC', available: false })
    await expect(makeClient(gw).openSession({ deposit: 10_000_000n, asset: 'USDC' })).rejects.toThrow('not accepted right now')
    // straight to the gateway: a channel in USDC is refused while there is no rate
    const ch = gw.channels.create({ funder: 'G', recipient: gw.payee, token: d.assets![1]!.token, deposit: 10_000_000n, commitmentKey: 'GK' })
    const res = await gw.fetch(`${GW}/v1/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: ch.channel, commitmentKey: 'GK' }) })
    expect(res.status).toBe(503)
    const other = gw.channels.create({ funder: 'G', recipient: gw.payee, token: 'CNOTACCEPTED', deposit: 10_000_000n, commitmentKey: 'GK' })
    const res2 = await gw.fetch(`${GW}/v1/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: other.channel, commitmentKey: 'GK' }) })
    expect(res2.status).toBe(400)
    expect(JSON.stringify(await res2.json())).toContain('not an asset this gateway accepts')
  })

  it('dashboards and stats never add amounts in different assets', async () => {
    const TOKEN = 'a'.repeat(32)
    const gw = makeGateway({ ASSETS: 'XLM,USDC', ASSET: 'XLM', WINDOW_TOKENS: '256', METER_INTERVAL: '32', ADMIN_TOKEN: TOKEN }, { rates: new FixedRates({ USDC: RATE }) })
    const ask = async (asset: string) => {
      const client = makeClient(gw)
      await client.openSession({ deposit: 10_000_000n, asset })
      const ai = new OpenAI({ baseURL: client.baseURL, apiKey: 'x', fetch: client.fetch, maxRetries: 0 })
      const st = await ai.chat.completions.create({ model: MODEL, stream: true, messages: [{ role: 'user', content: 'hello' }] })
      for await (const c of st) void c
      return client.ledger!.U
    }
    const usdcU = await ask('USDC')
    const xlmU = await ask('XLM')
    const overview = async (q = '') => (await (await gw.fetch(`${GW}/v1/admin/overview${q}`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as { shown: string; totals: { consumed: string; sessions: number }; assets: { code: string }[] }
    const xlm = await overview()
    expect(xlm.shown).toBe('XLM')
    expect(xlm.assets.map((a) => a.code)).toEqual(['XLM', 'USDC'])
    expect(xlm.totals).toMatchObject({ consumed: xlmU.toString(), sessions: 1 })
    const usdc = await overview('?asset=USDC')
    expect(usdc).toMatchObject({ shown: 'USDC', totals: { consumed: usdcU.toString(), sessions: 1 } })
    const stats = (await (await gw.fetch(`${GW}/v1/stats`)).json()) as { consumed: string; sessions: number; latest: { token: string } }
    expect(stats.consumed).toBe(xlmU.toString())
    expect(stats.sessions).toBe(2)
    expect(stats.latest.token).toBe(gw.cfg.TOKEN_CONTRACT)
  })

  it('a single-asset gateway publishes no list, as before', async () => {
    expect((await discover(makeGateway())).assets).toBeUndefined()
  })
})

describe('live rates', () => {
  it('takes the side of the book less favourable to the funder', async () => {
    // a lopsided book like testnet's: selling 10 XLM "gets" 14.26 USDC, but 10 USDC sell for 90.84 XLM
    const book = (async (url: string) => {
      const sellingXlm = String(url).includes('source_asset_type=native')
      return new Response(JSON.stringify({ _embedded: { records: [{ destination_amount: sellingXlm ? '14.2634544' : '90.8386915' }] } }))
    }) as unknown as typeof fetch
    const usdc = { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' }
    const r = await conservativeRate({ code: 'XLM' }, usdc, 'stellar:testnet', { fetch: book })
    // XLM per USDC: 9.08 from buying XLM, not 0.70 from selling it
    expect(r).toMatchObject({ num: '908386915', den: '100000000' })
    expect(convert(20_000n, r)).toBe(181_678n)
    // one side with no offers: the other still prices it
    const oneSided = (async (url: string) => new Response(JSON.stringify({ _embedded: { records: String(url).includes('source_asset_type=native') ? [] : [{ destination_amount: '90.8386915' }] } }))) as unknown as typeof fetch
    expect(await conservativeRate({ code: 'XLM' }, usdc, 'stellar:testnet', { fetch: oneSided })).toMatchObject({ num: '908386915', den: '100000000' })
  })

  const horizon = (amount: string | null) =>
    (async () => new Response(JSON.stringify({ _embedded: { records: amount ? [{ destination_amount: '1.0' }, { destination_amount: amount }] : [] } }))) as unknown as typeof fetch

  it('quotes what 10 units of the asset sell for, taking the best path', async () => {
    const r = await quote({ code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' }, { code: 'XLM' }, 'stellar:testnet', { fetch: horizon('90.9090909'), now: () => 5 })
    expect(r).toEqual({ num: '100000000', den: '909090909', at: 5 })
  })

  it('goes unavailable when a quote is older than the limit, or there are no offers', async () => {
    let now = 1_000
    const usdc = { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' }
    const live = new LiveRates({ pricing: { code: 'XLM' }, accepted: [usdc], network: 'stellar:testnet', maxAgeMs: 60_000, fetch: horizon('90.9090909'), now: () => now })
    expect(live.rate(usdc)).toEqual({ reason: 'no exchange rate yet' })
    await live.refresh()
    expect('rate' in live.rate(usdc)).toBe(true)
    now += 61_000
    expect(live.rate(usdc)).toMatchObject({ reason: expect.stringContaining('old') })
    const empty = new LiveRates({ pricing: { code: 'XLM' }, accepted: [usdc], network: 'stellar:testnet', maxAgeMs: 60_000, fetch: horizon(null) })
    await empty.refresh()
    expect(empty.rate(usdc)).toMatchObject({ reason: expect.stringContaining('no USDC → XLM offers') })
  })
})
