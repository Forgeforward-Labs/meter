import { z } from 'zod'
import { NetworkId } from '@meter/protocol'

const XLM_SAC_TESTNET = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'

const Int = (def: number) => z.coerce.number().int().positive().default(def)
const Big = (def: string) => z.string().regex(/^\d+$/).default(def).transform((s) => BigInt(s))
const Opt = z.string().optional().transform((s) => (s ? s : undefined))

export const ConfigSchema = z.object({
  PORT: Int(8787),
  NETWORK: NetworkId.default('stellar:testnet'),
  RPC_URL: Opt,
  CHANNEL_MODE: z.enum(['local', 'stellar']).default('local'),
  GATEWAY_PUBLIC_KEY: Opt,
  GATEWAY_SECRET_KEY: Opt,
  TOKEN_CONTRACT: z.string().default(XLM_SAC_TESTNET),
  CHANNEL_WASM_HASH: Opt,
  WINDOW_TOKENS: Int(256),
  METER_INTERVAL: Int(32),
  MIN_DEPOSIT: Big('10000000'),
  /** ~5 s per ledger; 720 ≈ 1 hour to react to a funder's close_start */
  MIN_REFUND_WAIT_LEDGERS: Int(720),
  PAUSE_TIMEOUT_MS: Int(10_000),
  IDLE_CLOSE_MS: Int(900_000),
  DB_PATH: z.string().default('./data/meter.db'),
  MODEL_BACKEND: z.enum(['mock', 'openai']).default('mock'),
  UPSTREAM_BASE_URL: z.string().default('https://openrouter.ai/api/v1'),
  UPSTREAM_API_KEY: Opt,
  /** model name sent upstream for every Meter model (e.g. llama3.2:3b for Ollama); overrides the per-model `upstream` */
  UPSTREAM_MODEL: Opt,
  /** JSON array of {id, priceIn1k, priceOut1k, upstream?}; overrides the default price list */
  MODELS: Opt,
  MOCK_TOKEN_MS: z.coerce.number().int().nonnegative().default(20),
  SESSION_OPEN_PER_MIN: Int(20),
  LOG_LEVEL: z.string().default('info'),
  /** allow CORS from the web demo */
  CORS_ORIGIN: z.string().default('*'),
})

export type Config = z.infer<typeof ConfigSchema>

export interface ModelConfig {
  id: string
  priceIn1k: bigint
  priceOut1k: bigint
  /** model name sent upstream for the openai backend */
  upstream?: string
}

export const DEFAULT_MODELS: ModelConfig[] = [
  // 0.0005 XLM / 1k prompt, 0.002 XLM / 1k completion
  { id: 'meter-chat-1', priceIn1k: 5_000n, priceOut1k: 20_000n, upstream: 'meta-llama/llama-3.1-8b-instruct' },
]

const ModelsJson = z.array(
  z.object({ id: z.string(), priceIn1k: z.string().regex(/^\d+$/), priceOut1k: z.string().regex(/^\d+$/), upstream: z.string().optional() }),
)

export function loadModels(cfg: Config): ModelConfig[] {
  const models = cfg.MODELS ? parseModels(cfg.MODELS) : DEFAULT_MODELS
  return cfg.UPSTREAM_MODEL ? models.map((m) => ({ ...m, upstream: cfg.UPSTREAM_MODEL })) : models
}

function parseModels(json: string): ModelConfig[] {
  return ModelsJson.parse(JSON.parse(json)).map((m) => ({
    id: m.id,
    priceIn1k: BigInt(m.priceIn1k),
    priceOut1k: BigInt(m.priceOut1k),
    ...(m.upstream ? { upstream: m.upstream } : {}),
  }))
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const cfg = ConfigSchema.parse(env)
  if (cfg.CHANNEL_MODE === 'stellar' && (!cfg.GATEWAY_PUBLIC_KEY || !cfg.GATEWAY_SECRET_KEY)) {
    throw new Error('CHANNEL_MODE=stellar needs GATEWAY_PUBLIC_KEY and GATEWAY_SECRET_KEY (run `pnpm demo` or `pnpm testnet:setup`)')
  }
  if (cfg.MODEL_BACKEND === 'openai' && !cfg.UPSTREAM_API_KEY && !/localhost|127\.0\.0\.1/.test(cfg.UPSTREAM_BASE_URL)) {
    throw new Error('MODEL_BACKEND=openai needs UPSTREAM_API_KEY (or a local UPSTREAM_BASE_URL such as Ollama)')
  }
  return cfg
}
