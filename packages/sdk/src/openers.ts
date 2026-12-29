import type { Discovery } from '@meter/protocol'
import { normalizeGatewayUrl } from './url'

export interface OpenChannelParams {
  deposit: bigint
  /** gateway payee (channel recipient) */
  recipient: string
  token: string
  /** ed25519 public key (G...) whose signatures the channel will accept */
  commitmentKey: string
  discovery: Discovery
}

export interface OpenedChannel {
  channel: string
  txHash: string
}

/** Deploys a one-way-channel with a deposit. The stellar implementation lands after the testnet spike. */
export interface ChannelOpener {
  open(p: OpenChannelParams): Promise<OpenedChannel>
}

/**
 * Uses the gateway's /dev/channels fake chain (CHANNEL_MODE=local only). `funder` records
 * whose channel it is, so it shows on that wallet's dashboard; there is no real deposit.
 */
export function devChannelOpener(gatewayUrl: string, fetchImpl: typeof fetch = fetch, opts: { funder?: string } = {}): ChannelOpener {
  return {
    async open(p) {
      if (p.discovery.channelMode !== 'local') throw new Error('devChannelOpener needs a gateway in CHANNEL_MODE=local')
      const res = await fetchImpl(`${normalizeGatewayUrl(gatewayUrl)}/dev/channels`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ commitmentKey: p.commitmentKey, deposit: p.deposit.toString(), token: p.token, ...(opts.funder ? { funder: opts.funder } : {}) }),
      })
      if (!res.ok) throw new Error(`dev channel open failed: ${res.status} ${await res.text()}`)
      return (await res.json()) as OpenedChannel
    },
  }
}
