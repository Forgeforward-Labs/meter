import { serve } from '@hono/node-server'
import { Keypair } from '@stellar/stellar-sdk'
import { createApp } from './app'
import { createBackends } from './backends'
import { LocalChannelAdapter } from './channel/local'
import { StellarChannelAdapter } from './channel/stellar'
import { detectOllamaModels, loadConfig, loadModels } from './config'
import { isNative, loadTokenizer } from '@meter/protocol'
import { acquireAsset } from '@meter/sdk'
import { createLogger } from './logger'
import { LiveRates } from './rates'
import { checkStorage } from './storage'
import { Store } from './store'

await loadTokenizer()
const cfg = loadConfig()
const log = createLogger(cfg.LOG_LEVEL)
// No OLLAMA_MODELS: offer whatever a running Ollama has installed.
if (!cfg.MODELS && !cfg.OLLAMA_MODELS) {
  const found = await detectOllamaModels(cfg.OLLAMA_BASE_URL)
  if (found.length) cfg.OLLAMA_MODELS = found.join(',')
}
const models = loadModels(cfg)
const storage = checkStorage(cfg.DB_PATH)
if (storage.durable === false) {
  const msg = 'DATABASE WILL NOT SURVIVE A RESTART: open sessions and their signatures will be lost, and those deposits can only come back through the funder refund path'
  if (cfg.CHANNEL_MODE === 'stellar') log.error({ storage: storage.detail }, msg)
  else log.warn({ storage: storage.detail }, msg)
}
const store = new Store(cfg.DB_PATH)
store.setPrices(models.map((m) => ({ model: m.id, in1k: m.priceIn1k, out1k: m.priceOut1k, backend: m.backend ?? cfg.MODEL_BACKEND })))

// The payee key also signs a receipt for every answer. Local mode without keys gets a throwaway one.
const signer = cfg.GATEWAY_SECRET_KEY ? Keypair.fromSecret(cfg.GATEWAY_SECRET_KEY) : cfg.GATEWAY_PUBLIC_KEY ? undefined : Keypair.random()
const payee = cfg.GATEWAY_PUBLIC_KEY ?? signer!.publicKey()
// The payee needs a trustline to be paid in a classic asset such as USDC: add any that are missing.
if (cfg.CHANNEL_MODE === 'stellar') {
  for (const asset of cfg.ASSETS.filter((a) => !isNative(a))) {
    try {
      const r = await acquireAsset(Keypair.fromSecret(cfg.GATEWAY_SECRET_KEY!), asset, 0n, cfg.NETWORK)
      if (r.trusted) log.info({ asset: asset.code, tx: r.hash }, 'added the payee trustline')
    } catch (e) {
      log.error({ asset: asset.code, err: (e as Error).message }, 'PAYEE CANNOT HOLD THE ASSET: closes will fail until it has a trustline')
    }
  }
}
// Assets after the first are priced at a live rate from the Stellar exchange.
const rates = cfg.ASSETS.length > 1
  ? new LiveRates({ pricing: cfg.ASSET, accepted: cfg.ASSETS.slice(1), network: cfg.NETWORK, maxAgeMs: cfg.RATE_MAX_AGE_MS, log })
  : undefined
await rates?.start(cfg.RATE_REFRESH_MS)
const channels =
  cfg.CHANNEL_MODE === 'stellar'
    ? new StellarChannelAdapter({ network: cfg.NETWORK, rpcUrl: cfg.RPC_URL, gatewaySecret: cfg.GATEWAY_SECRET_KEY!, wasmHash: cfg.CHANNEL_WASM_HASH ?? null })
    : new LocalChannelAdapter(cfg.NETWORK)
const { default: backend, ...backends } = createBackends(cfg)

const { app, mgr } = createApp({ cfg, models, store, channels, backend, backends, log, payee, storage, ...(rates ? { rates } : {}), ...(signer ? { signer } : {}) })

const sweep = setInterval(() => {
  mgr.closeIdle(cfg.IDLE_CLOSE_MS).catch((e: unknown) => log.error({ err: (e as Error).message }, 'idle sweep failed'))
}, Math.min(30_000, cfg.IDLE_CLOSE_MS))

const server = serve({ fetch: app.fetch, port: cfg.PORT }, (info) => {
  log.info({ port: info.port, channelMode: channels.mode, models: models.map((m) => m.id), network: cfg.NETWORK, assets: cfg.ASSETS.map((a) => a.code), payee }, 'meter gateway listening')
})

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    clearInterval(sweep)
    rates?.stop()
    server.close()
    store.close()
    process.exit(0)
  })
}
