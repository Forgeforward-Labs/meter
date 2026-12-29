/**
 * The asset a gateway bills in. A channel holds one Stellar asset through its Stellar Asset
 * Contract (SAC): native XLM, or a classic asset such as USDC. Every Stellar asset has 7
 * decimals, so base units and the money math are the same whichever one it is.
 */
import { Asset } from '@stellar/stellar-sdk'
import { NETWORK_PASSPHRASE } from './commitment'
import type { Discovery, NetworkId } from './schema'

export interface AssetInfo {
  /** XLM, or a classic asset code such as USDC */
  code: string
  /** the issuing account (G…); absent for native XLM */
  issuer?: string
}

export const XLM: AssetInfo = { code: 'XLM' }

/** Circle's USDC issuers. Test USDC comes from faucet.circle.com or the testnet exchange. */
export const USDC_ISSUER: Record<NetworkId, string> = {
  'stellar:testnet': 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  'stellar:pubnet': 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
}

export const isNative = (a: AssetInfo): boolean => !a.issuer

/** `XLM` (or `native`), `USDC` (Circle's issuer on that network), or `CODE:ISSUER`. */
export function parseAsset(spec: string, network: NetworkId): AssetInfo {
  const s = spec.trim()
  if (/^(xlm|native)$/i.test(s)) return XLM
  if (/^usdc$/i.test(s)) return { code: 'USDC', issuer: USDC_ISSUER[network] }
  const m = /^([A-Za-z0-9]{1,12}):(G[A-Z2-7]{55})$/.exec(s)
  if (!m) throw new Error(`asset must be XLM, USDC or CODE:ISSUER, got "${spec}"`)
  return { code: m[1]!, issuer: m[2]! }
}

export function stellarAsset(a: AssetInfo): Asset {
  return a.issuer ? new Asset(a.code, a.issuer) : Asset.native()
}

/** The asset's Stellar Asset Contract address (C…) on that network. */
export function assetContract(a: AssetInfo, network: NetworkId): string {
  return stellarAsset(a).contractId(NETWORK_PASSPHRASE[network])
}

/** What a gateway bills in; gateways from before `asset` was published bill in XLM. */
export function assetOf(d: Pick<Discovery, 'asset'> | null | undefined): AssetInfo {
  return d?.asset ?? XLM
}

/**
 * How many units of an accepted asset one unit of the pricing asset is worth, as an exact
 * ratio of base units: `amount` in the pricing asset is `convert(amount, rate)` in this one.
 * A live rate comes from the Stellar exchange: `num` base units of the asset sell for `den`
 * base units of the pricing asset, which is what the gateway could get for what it is paid.
 */
export interface Rate {
  num: string
  den: string
  /** when it was quoted, ms since the epoch */
  at: number
}

export const PARITY: Rate = { num: '1', den: '1', at: 0 }

/** `amount` (pricing asset) in the other asset, rounded up to a whole base unit. */
export function convert(amount: bigint, rate: Pick<Rate, 'num' | 'den'>): bigint {
  const num = BigInt(rate.num)
  const den = BigInt(rate.den)
  if (num <= 0n || den <= 0n) throw new RangeError('rate must be positive')
  return (amount * num + den - 1n) / den
}

/** 1 unit of the pricing asset in the other asset, as a decimal string with 7 places (display only). */
export function rateText(rate: Pick<Rate, 'num' | 'den'>): string {
  const per = (10_000_000n * BigInt(rate.num)) / BigInt(rate.den)
  const whole = per / 10_000_000n
  const frac = (per % 10_000_000n).toString().padStart(7, '0')
  return `${whole}.${frac}`
}
