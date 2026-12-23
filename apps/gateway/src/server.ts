import { serve } from '@hono/node-server'
import { Keypair } from '@stellar/stellar-sdk'
import { createApp } from './app'
import { MockBackend } from './backends/mock'
import { OpenAICompatibleBackend } from './backends/openai'
import { LocalChannelAdapter } from './channel/local'
import { StellarChannelAdapter } from './channel/stellar'
import { loadConfig, loadModels } from './config'
import { loadTokenizer } from '@meter/protocol'
import { createLogger } from './logger'
import { Store } from './store'

await loadTokenizer()
const cfg = loadConfig()
const log = createLogger(cfg.LOG_LEVEL)
const models = loadModels(cfg)
const store = new Store(cfg.DB_PATH)
store.setPrices(models.map((m) => ({ model: m.id, in1k: m.priceIn1k, out1k: m.priceOut1k, backend: cfg.MODEL_BACKEND })))

const payee = cfg.GATEWAY_PUBLIC_KEY ?? Keypair.random().publicKey()
const channels =
  cfg.CHANNEL_MODE === 'stellar'
    ? new StellarChannelAdapter({ network: cfg.NETWORK, rpcUrl: cfg.RPC_URL, gatewaySecret: cfg.GATEWAY_SECRET_KEY!, wasmHash: cfg.CHANNEL_WASM_HASH ?? null })
    : new LocalChannelAdapter(cfg.NETWORK)
const backend = cfg.MODEL_BACKEND === 'openai' ? new OpenAICompatibleBackend(cfg.UPSTREAM_BASE_URL, cfg.UPSTREAM_API_KEY) : new MockBackend(cfg.MOCK_TOKEN_MS)

const { app, mgr } = createApp({ cfg, models, store, channels, backend, log, payee })

const sweep = setInterval(() => {
  mgr.closeIdle(cfg.IDLE_CLOSE_MS).catch((e: unknown) => log.error({ err: (e as Error).message }, 'idle sweep failed'))
}, Math.min(30_000, cfg.IDLE_CLOSE_MS))

const server = serve({ fetch: app.fetch, port: cfg.PORT }, (info) => {
  log.info({ port: info.port, channelMode: channels.mode, backend: backend.name, network: cfg.NETWORK, payee }, 'meter gateway listening')
})

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    clearInterval(sweep)
    server.close()
    store.close()
    process.exit(0)
  })
}
