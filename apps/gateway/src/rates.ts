/**
 * Live exchange rates for the assets a gateway accepts besides its pricing asset.
 *
 * Each rate comes from real quotes on the Stellar exchange (Horizon's strict-send paths), taken
 * both ways: what selling REF units of the accepted asset brings in the pricing asset, and what
 * selling REF units of the pricing asset brings in the accepted one. The rate used is the side
 * that asks more of the accepted asset per pricing unit, so the gateway is never paid less than
 * its price by either measure, and a lopsided book (testnet's XLM/USDC, where one side is
 * thin junk offers) cannot make an asset look cheap. Quotes refresh in the background; a rate
 * older than `maxAgeMs` makes that asset unavailable until a new quote arrives.
 */
import { DEFAULT_HORIZON } from '@meter/sdk'
import { isNative, toBaseUnits, type AssetInfo, type NetworkId, type Rate } from '@meter/protocol'
import type { Logger } from './logger'

/** units of the accepted asset sold for a quote: small enough for thin books, big enough to skip dust */
export const REF_UNITS = 10

export interface RateSource {
  /** the current rate for an accepted asset, or why there is none */
  rate(a: AssetInfo): { rate: Rate } | { reason: string }
}

const key = (a: AssetInfo) => (a.issuer ? `${a.code}:${a.issuer}` : 'native')

function horizonAsset(prefix: 'source' | 'destination', a: AssetInfo): Record<string, string> {
  if (prefix === 'destination') return { destination_assets: isNative(a) ? 'native' : `${a.code}:${a.issuer}` }
  if (isNative(a)) return { source_asset_type: 'native' }
  return {
    source_asset_type: a.code.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12',
    source_asset_code: a.code,
    source_asset_issuer: a.issuer!,
  }
}

/** One quote: what REF_UNITS of `from` sell for in `to` on the exchange right now. */
export async function quote(from: AssetInfo, to: AssetInfo, network: NetworkId, opts: { horizonUrl?: string; fetch?: typeof fetch; now?: () => number } = {}): Promise<Rate> {
  const f = opts.fetch ?? fetch
  const q = new URLSearchParams({ ...horizonAsset('source', from), source_amount: String(REF_UNITS), ...horizonAsset('destination', to) })
  const res = await f(`${opts.horizonUrl ?? DEFAULT_HORIZON[network]}/paths/strict-send?${q}`, { signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`horizon ${res.status}`)
  const body = (await res.json()) as { _embedded?: { records?: { destination_amount: string }[] } }
  // oxlint-disable-next-line no-underscore-dangle
  const best = (body._embedded?.records ?? []).map((r) => toBaseUnits(r.destination_amount)).reduce((m, v) => (v > m ? v : m), 0n)
  if (best <= 0n) throw new Error(`no ${from.code} → ${to.code} offers on the exchange`)
  return { num: toBaseUnits(String(REF_UNITS)).toString(), den: best.toString(), at: (opts.now ?? Date.now)() }
}

/** a/b > c/d for positive base-unit fractions, without floats */
const greater = (x: Pick<Rate, 'num' | 'den'>, y: Pick<Rate, 'num' | 'den'>) => BigInt(x.num) * BigInt(y.den) > BigInt(y.num) * BigInt(x.den)

/**
 * The rate for paying in `asset` when prices are in `pricing`: base units of `asset` per base
 * unit of `pricing` (num/den), the side less favourable to the funder. One side with no offers
 * leaves the other; neither throws.
 */
export async function conservativeRate(asset: AssetInfo, pricing: AssetInfo, network: NetworkId, opts: Parameters<typeof quote>[3] = {}): Promise<Rate> {
  const [sell, buy] = await Promise.allSettled([quote(asset, pricing, network, opts), quote(pricing, asset, network, opts)])
  // selling the asset: num asset units sent, den pricing units received; buying it: invert
  const sides: Rate[] = []
  if (sell.status === 'fulfilled') sides.push(sell.value)
  if (buy.status === 'fulfilled') sides.push({ num: buy.value.den, den: buy.value.num, at: buy.value.at })
  if (!sides.length) throw (sell as PromiseRejectedResult).reason
  return sides.reduce((a, b) => (greater(b, a) ? b : a))
}

export class LiveRates implements RateSource {
  private quotes = new Map<string, Rate>()
  private errors = new Map<string, string>()
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(
    private readonly o: {
      pricing: AssetInfo
      accepted: AssetInfo[]
      network: NetworkId
      maxAgeMs: number
      horizonUrl?: string | undefined
      fetch?: typeof fetch
      log?: Logger
      now?: () => number
    },
  ) {}

  private now(): number {
    return (this.o.now ?? Date.now)()
  }

  async refresh(): Promise<void> {
    await Promise.all(
      this.o.accepted.map(async (a) => {
        try {
          const r = await conservativeRate(a, this.o.pricing, this.o.network, { ...(this.o.horizonUrl ? { horizonUrl: this.o.horizonUrl } : {}), ...(this.o.fetch ? { fetch: this.o.fetch } : {}), now: () => this.now() })
          this.quotes.set(key(a), r)
          this.errors.delete(key(a))
        } catch (e) {
          this.errors.set(key(a), (e as Error).message)
          this.o.log?.warn({ asset: a.code, err: (e as Error).message }, 'exchange rate quote failed')
        }
      }),
    )
  }

  /** Quote now, then every `everyMs`. */
  async start(everyMs: number): Promise<void> {
    await this.refresh()
    this.timer = setInterval(() => void this.refresh(), everyMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }

  rate(a: AssetInfo): { rate: Rate } | { reason: string } {
    const r = this.quotes.get(key(a))
    if (!r) return { reason: this.errors.get(key(a)) ?? 'no exchange rate yet' }
    if (this.now() - r.at > this.o.maxAgeMs) return { reason: `exchange rate is ${Math.round((this.now() - r.at) / 1000)} s old` }
    return { rate: r }
  }
}

/** Fixed rates, for tests and offline demos: `{ USDC: { num, den } }` by asset code. */
export class FixedRates implements RateSource {
  constructor(private readonly rates: Record<string, Pick<Rate, 'num' | 'den'>>) {}
  rate(a: AssetInfo): { rate: Rate } | { reason: string } {
    const r = this.rates[a.code]
    return r ? { rate: { ...r, at: Date.now() } } : { reason: `no rate for ${a.code}` }
  }
}
