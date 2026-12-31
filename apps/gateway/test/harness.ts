import { Keypair } from '@stellar/stellar-sdk'
import { loadTokenizer } from '@meter/protocol'
import { MeterClient, devChannelOpener, type MeterClientOptions } from '@meter/sdk'
import { createApp } from '../src/app'
import { MockBackend } from '../src/backends/mock'
import { LocalChannelAdapter } from '../src/channel/local'
import { ConfigSchema, DEFAULT_MODELS, type ModelConfig } from '../src/config'
import type { Backends } from '../src/backends'
import { createLogger } from '../src/logger'
import { Store } from '../src/store'
import type { Backend } from '../src/backends/types'
import type { RateSource } from '../src/rates'

await loadTokenizer()

export const GW = 'http://meter.test'

export function makeGateway(over: Record<string, string> = {}, opts: { backend?: Backend; backends?: Omit<Backends, 'default'>; models?: ModelConfig[]; store?: Store; channels?: LocalChannelAdapter; payee?: string; rates?: RateSource; signer?: Keypair | null } = {}) {
  const cfg = ConfigSchema.parse({ WINDOW_TOKENS: '40', METER_INTERVAL: '8', PAUSE_TIMEOUT_MS: '300', MIN_DEPOSIT: '1000000', LOG_LEVEL: 'silent', ...over })
  const store = opts.store ?? new Store(':memory:')
  const channels = opts.channels ?? new LocalChannelAdapter(cfg.NETWORK)
  // the payee key signs receipts; `signer: null` runs a gateway without one
  const signer = opts.signer === undefined ? Keypair.random() : opts.signer
  const payee = opts.payee ?? signer?.publicKey() ?? Keypair.random().publicKey()
  const backend = opts.backend ?? new MockBackend(0)
  const g = createApp({ cfg, models: opts.models ?? DEFAULT_MODELS, store, channels, backend, ...(opts.backends ? { backends: opts.backends } : {}), ...(opts.rates ? { rates: opts.rates } : {}), log: createLogger('silent'), payee, ...(signer ? { signer } : {}) })
  // route all client traffic into the Hono app in-process
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => g.app.fetch(new Request(input, init))) as typeof fetch
  return { ...g, cfg, store, channels, payee, signer, fetch: fetchImpl }
}

export function makeClient(gw: ReturnType<typeof makeGateway>, over: Partial<MeterClientOptions> = {}) {
  return new MeterClient({
    gatewayUrl: GW,
    fetch: gw.fetch,
    opener: devChannelOpener(GW, gw.fetch),
    guard: { budget: 100_000_000n, maxPriceOut1k: 50_000n, payees: [gw.payee] },
    ...over,
  })
}

export const MODEL = DEFAULT_MODELS[0]!.id

export async function drain(res: Response): Promise<string> {
  return await res.text()
}
