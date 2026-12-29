import { z } from 'zod'
import { NetworkId, XLM, assetContract, parseAsset, type AssetInfo } from '@meter/protocol'

const Int = (def: number) => z.coerce.number().int().positive().default(def)
const Big = (def: string) => z.string().regex(/^\d+$/).default(def).transform((s) => BigInt(s))
const Opt = z.string().optional().transform((s) => (s ? s : undefined))

const ConfigObject = z.object({
  PORT: Int(8787),
  NETWORK: NetworkId.default('stellar:testnet'),
  RPC_URL: Opt,
  CHANNEL_MODE: z.enum(['local', 'stellar']).default('local'),
  GATEWAY_PUBLIC_KEY: Opt,
  GATEWAY_SECRET_KEY: Opt,
  /** keeps dashboard sign-ins valid across restarts; random per process when unset */
  AUTH_SECRET: Opt,
  /** bearer token for the operator dashboard (/v1/admin/*); unset = off */
  ADMIN_TOKEN: Opt.refine((s) => s === undefined || s.length >= 24, 'ADMIN_TOKEN must be at least 24 characters'),
  /**
   * What prices are set in: XLM, USDC (Circle's issuer on NETWORK) or CODE:ISSUER. Alone, it is
   * also the only asset channels may hold. Unset: USDC when ASSETS lists it, else the first of
   * ASSETS, else XLM.
   */
  ASSET: Opt,
  /** the asset's Stellar Asset Contract; derived from ASSET when unset, and must match it when set */
  TOKEN_CONTRACT: Opt,
  /**
   * Every asset channels may hold, comma-separated, in any order (e.g. XLM,USDC). Prices are in
   * ASSET (by default USDC when listed, so bills are in dollars); the others are priced at a
   * live rate from the Stellar exchange, fixed per session when it opens. Unset = only ASSET.
   */
  ASSETS: Opt,
  /** how often exchange rates are re-quoted */
  RATE_REFRESH_MS: Int(60_000),
  /** an asset whose last quote is older than this is not offered (opens in it are refused) */
  RATE_MAX_AGE_MS: Int(300_000),
  CHANNEL_WASM_HASH: Opt,
  WINDOW_TOKENS: Int(256),
  METER_INTERVAL: Int(32),
  MIN_DEPOSIT: Big('10000000'),
  /** ~5 s per ledger; 720 ≈ 1 hour to react to a funder's close_start */
  MIN_REFUND_WAIT_LEDGERS: Int(720),
  PAUSE_TIMEOUT_MS: Int(10_000),
  /**
   * Demo only, refused on pubnet: over-report completion tokens by this percentage and bill
   * the inflated count, to show the client refusing to pay. 0 = honest. Also switchable live
   * from the operator dashboard.
   */
  DISHONEST_OVERREPORT_PCT: z.coerce.number().int().min(0).max(100).default(0),
  IDLE_CLOSE_MS: Int(900_000),
  DB_PATH: z.string().default('./data/meter.db'),
  MODEL_BACKEND: z.enum(['mock', 'openai']).default('mock'),
  UPSTREAM_BASE_URL: z.string().default('https://openrouter.ai/api/v1'),
  UPSTREAM_API_KEY: Opt,
  /** model name sent upstream for every Meter model (e.g. llama3.2:3b for Ollama); overrides the per-model `upstream` */
  UPSTREAM_MODEL: Opt,
  /** JSON array of {id, priceIn1k, priceOut1k, upstream?, backend?}; overrides every other model setting */
  MODELS: Opt,
  /** Ollama (local, free): comma-separated model names, e.g. qwen2.5:0.5b,llama3.2:3b */
  OLLAMA_MODELS: Opt,
  OLLAMA_BASE_URL: z.string().default('http://localhost:11434/v1'),
  /** OpenRouter: an API key enables it; OPENROUTER_MODELS picks the models (default: two free ones) */
  OPENROUTER_API_KEY: Opt,
  OPENROUTER_MODELS: Opt,
  OPENROUTER_BASE_URL: z.string().default('https://openrouter.ai/api/v1'),
  /** Claude: an API key (or CLAUDE_MODELS with an `ant auth login` profile) enables it */
  ANTHROPIC_API_KEY: Opt,
  CLAUDE_MODELS: Opt,
  MOCK_TOKEN_MS: z.coerce.number().int().nonnegative().default(20),
  SESSION_OPEN_PER_MIN: Int(20),
  /** chat requests per client IP per minute (a paid pause's retry counts too) */
  CHAT_PER_MIN: Int(60),
  /** chat requests per session per minute */
  CHAT_SESSION_PER_MIN: Int(30),
  /** chat requests one session may have in flight at once */
  CHAT_SESSION_CONCURRENCY: Int(2),
  /** chat requests in flight across the whole gateway; caps the upstream model bill */
  CHAT_MAX_ACTIVE: Int(32),
  /**
   * Behind a reverse proxy (Railway, Fly, nginx): take the client IP from the last
   * X-Forwarded-For entry, the one the proxy added. Off: the socket address, and
   * X-Forwarded-For is ignored, since any caller can set it.
   */
  TRUST_PROXY: z.enum(['true', 'false', '1', '0', '']).default('false').transform((v) => v === 'true' || v === '1'),
  LOG_LEVEL: z.string().default('info'),
  /** origins allowed to call the gateway from a browser: `*`, or a comma-separated list (e.g. the hosted web app) */
  CORS_ORIGIN: z.string().default('*').transform((s) => {
    const list = s.split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean)
    return list.length === 0 || list.includes('*') ? '*' : list
  }),
})

export const ConfigSchema = ConfigObject.transform((c, ctx) => {
  let asset: AssetInfo
  let assets: AssetInfo[]
  try {
    const same = (a: AssetInfo, b: AssetInfo) => a.code === b.code && a.issuer === b.issuer
    const listed = c.ASSETS ? c.ASSETS.split(',').map((x) => x.trim()).filter(Boolean).map((x) => parseAsset(x, c.NETWORK)) : []
    const usdc = parseAsset('USDC', c.NETWORK)
    // a stablecoin by default: bills are in dollars, and XLM is the one converted
    asset = c.ASSET ? parseAsset(c.ASSET, c.NETWORK) : listed.find((a) => same(a, usdc)) ?? listed[0] ?? XLM
    if (listed.length && !listed.some((a) => same(a, asset))) throw new Error(`ASSET ${asset.code} must be one of ASSETS`)
    assets = [asset] // the pricing asset first
    for (const a of listed) if (!assets.some((b) => same(a, b))) assets.push(a)
  } catch (e) {
    ctx.addIssue({ code: 'custom', path: ['ASSET'], message: (e as Error).message })
    return z.NEVER
  }
  const derived = assetContract(asset, c.NETWORK)
  if (c.TOKEN_CONTRACT && c.TOKEN_CONTRACT !== derived) {
    ctx.addIssue({ code: 'custom', path: ['TOKEN_CONTRACT'], message: `TOKEN_CONTRACT ${c.TOKEN_CONTRACT} is not the ${asset.code} contract on ${c.NETWORK} (${derived}); set ASSET instead` })
    return z.NEVER
  }
  return { ...c, ASSET: asset, ASSETS: assets, TOKEN_CONTRACT: derived }
})

export type Config = z.infer<typeof ConfigSchema>

/** backend ids a model can route to; `default` is the single MODEL_BACKEND (mock or openai) */
export type BackendId = 'default' | 'mock' | 'ollama' | 'openrouter' | 'claude'

export interface ModelConfig {
  id: string
  priceIn1k: bigint
  priceOut1k: bigint
  /** model name sent upstream for OpenAI-compatible backends */
  upstream?: string
  /** which backend serves it; omitted = `default` */
  backend?: BackendId
}

/** OpenRouter's free models change often; override with OPENROUTER_MODELS. */
export const DEFAULT_OPENROUTER_MODELS = ['liquid/lfm-3-1.7b:free', 'nvidia/nemotron-3.5-lightning:free', 'openrouter/free']
export const DEFAULT_CLAUDE_MODELS = ['claude-opus-5-6']
/** 0.0005 / 1k prompt, 0.002 / 1k completion, in the gateway's asset (XLM or USDC) */
const DEFAULT_PRICE = { priceIn1k: 5_000n, priceOut1k: 20_000n }
/** Claude costs more upstream: 0.005 / 1k prompt, 0.02 / 1k completion */
const CLAUDE_PRICE = { priceIn1k: 50_000n, priceOut1k: 200_000n }
/** canned answers, always offered next to real models so the demo works offline */
export const DEMO_MODEL: ModelConfig = { id: 'demo/meter-mock', ...DEFAULT_PRICE, backend: 'mock' }

export const DEFAULT_MODELS: ModelConfig[] = [
  { id: 'meter-chat-1', ...DEFAULT_PRICE, upstream: 'meta-llama/llama-3.1-8b-instruct' },
]

const ModelsJson = z.array(
  z.object({
    id: z.string(),
    priceIn1k: z.string().regex(/^\d+$/),
    priceOut1k: z.string().regex(/^\d+$/),
    upstream: z.string().optional(),
    backend: z.enum(['default', 'mock', 'ollama', 'openrouter', 'claude']).optional(),
  }),
)

const list = (s: string | undefined) => (s ?? '').split(',').map((x) => x.trim()).filter(Boolean)

/**
 * The model catalog, in order of precedence:
 * 1. MODELS (explicit JSON, any backend per model);
 * 2. OLLAMA_MODELS, OPENROUTER_API_KEY and/or Claude: one Meter model per upstream
 *    model, named `<provider>/<name>`, plus the demo model;
 * 3. otherwise the single default model on MODEL_BACKEND (mock unless set).
 */
export function loadModels(cfg: Config): ModelConfig[] {
  if (cfg.MODELS) return parseModels(cfg.MODELS)
  const catalog: ModelConfig[] = [
    ...list(cfg.OLLAMA_MODELS).map((name) => ({ id: `ollama/${name}`, ...DEFAULT_PRICE, upstream: name, backend: 'ollama' as const })),
    ...(cfg.OPENROUTER_API_KEY ? (list(cfg.OPENROUTER_MODELS).length ? list(cfg.OPENROUTER_MODELS) : DEFAULT_OPENROUTER_MODELS) : []).map((name) => ({
      id: `openrouter/${name}`, ...DEFAULT_PRICE, upstream: name, backend: 'openrouter' as const,
    })),
    ...(claudeEnabled(cfg) ? (list(cfg.CLAUDE_MODELS).length ? list(cfg.CLAUDE_MODELS) : DEFAULT_CLAUDE_MODELS) : []).map((name) => ({
      id: `claude/${name}`, ...CLAUDE_PRICE, upstream: name, backend: 'claude' as const,
    })),
  ]
  if (catalog.length) return [...catalog, DEMO_MODEL]
  return cfg.UPSTREAM_MODEL ? DEFAULT_MODELS.map((m) => ({ ...m, upstream: cfg.UPSTREAM_MODEL })) : DEFAULT_MODELS
}

export const claudeEnabled = (cfg: Config) => Boolean(cfg.ANTHROPIC_API_KEY || cfg.CLAUDE_MODELS)

export interface ProviderStatus {
  id: 'ollama' | 'openrouter' | 'claude' | 'mock'
  label: string
  enabled: boolean
  /** how to turn it on, when it is off */
  hint?: string
}

/** Every provider Meter knows, with whether this gateway serves any of its models. */
export function providerStatus(servedBackends: string[]): ProviderStatus[] {
  const served = new Set(servedBackends)
  const p = (id: ProviderStatus['id'], label: string, hint: string): ProviderStatus =>
    served.has(id) ? { id, label, enabled: true } : { id, label, enabled: false, hint }
  return [
    p('ollama', 'Ollama', 'start Ollama and pull a model, or set OLLAMA_MODELS'),
    p('openrouter', 'OpenRouter', 'set OPENROUTER_API_KEY'),
    p('claude', 'Claude', 'set ANTHROPIC_API_KEY'),
    p('mock', 'Demo', 'always on when another provider is'),
  ]
}

/** Names of the models installed in a local Ollama, or [] if it is not running. Embedding models are skipped. */
export async function detectOllamaModels(baseUrl: string, timeoutMs = 1500): Promise<string[]> {
  try {
    const root = baseUrl.replace(/\/v1\/?$/, '').replace(/\/$/, '')
    const res = await fetch(`${root}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return []
    const body = (await res.json()) as { models?: { name?: string }[] }
    return (body.models ?? []).map((m) => m.name ?? '').filter((n) => n && !/embed/i.test(n))
  } catch {
    return []
  }
}

function parseModels(json: string): ModelConfig[] {
  return ModelsJson.parse(JSON.parse(json)).map((m) => ({
    id: m.id,
    priceIn1k: BigInt(m.priceIn1k),
    priceOut1k: BigInt(m.priceOut1k),
    ...(m.upstream ? { upstream: m.upstream } : {}),
    ...(m.backend ? { backend: m.backend } : {}),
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
  if (cfg.OPENROUTER_MODELS && !cfg.OPENROUTER_API_KEY) {
    throw new Error('OPENROUTER_MODELS needs OPENROUTER_API_KEY (free key at https://openrouter.ai/keys)')
  }
  return cfg
}
