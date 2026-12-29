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
