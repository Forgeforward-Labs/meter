import { serve } from '@hono/node-server'
import { Keypair } from '@stellar/stellar-sdk'
import { createApp } from './app'
import { createBackends } from './backends'
import { LocalChannelAdapter } from './channel/local'
import { StellarChannelAdapter } from './channel/stellar'
import { detectOllamaModels, loadConfig, loadModels } from './config'
import { loadTokenizer } from '@meter/protocol'
import { createLogger } from './logger'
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
const store = new Store(cfg.DB_PATH)
store.setPrices(models.map((m) => ({ model: m.id, in1k: m.priceIn1k, out1k: m.priceOut1k, backend: m.backend ?? cfg.MODEL_BACKEND })))

const payee = cfg.GATEWAY_PUBLIC_KEY ?? Keypair.random().publicKey()
const channels =
  cfg.CHANNEL_MODE === 'stellar'
    ? new StellarChannelAdapter({ network: cfg.NETWORK, rpcUrl: cfg.RPC_URL, gatewaySecret: cfg.GATEWAY_SECRET_KEY!, wasmHash: cfg.CHANNEL_WASM_HASH ?? null })
    : new LocalChannelAdapter(cfg.NETWORK)
const { default: backend, ...backends } = createBackends(cfg)

const { app, mgr } = createApp({ cfg, models, store, channels, backend, backends, log, payee })

const sweep = setInterval(() => {
  mgr.closeIdle(cfg.IDLE_CLOSE_MS).catch((e: unknown) => log.error({ err: (e as Error).message }, 'idle sweep failed'))
}, Math.min(30_000, cfg.IDLE_CLOSE_MS))

const server = serve({ fetch: app.fetch, port: cfg.PORT }, (info) => {
  log.info({ port: info.port, channelMode: channels.mode, models: models.map((m) => m.id), network: cfg.NETWORK, payee }, 'meter gateway listening')
})

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    clearInterval(sweep)
    server.close()
    store.close()
    process.exit(0)
  })
}
