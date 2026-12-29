/**
 * Gateway operator API (`/v1/admin/*`, `Authorization: Bearer <ADMIN_TOKEN>`). Amounts are
 * decimal strings of base units (parse with BigInt); times are milliseconds since the epoch.
 */

export interface OperatorModel {
  id: string
  backend: string
  /** paused models are hidden from discovery and refuse new requests */
  enabled: boolean
  priceIn1k: string
  priceOut1k: string
  /** prices from the gateway's configuration, before any change made here */
  configPriceIn1k: string
  configPriceOut1k: string
  /** prices or the pause were changed here (stored in the gateway database) */
  overridden: boolean
}

export interface OperatorSession {
  sessionId: string
  channel: string
  funder: string
  status: 'open' | 'closing' | 'closed'
  deposit: string
  consumed: string
  signed: string
  paid: string | null
  refunded: string | null
  closeTx: string | null
  createdAt: number
  lastActivityAt: number
  requests: number
  tokens: number
  streaming: boolean
}

export interface RevenueDay {
  /** UTC date, YYYY-MM-DD */
  day: string
  requests: number
  tokens: number
  /** consumed that day, in base units */
  revenue: string
}

export interface RevenueModel {
  model: string
  backend: string
  requests: number
  promptTokens: number
  completionTokens: number
  revenue: string
}

/** GET /v1/admin/overview */
export interface OperatorOverview {
  payee: string
  network: string
  channelMode: 'local' | 'stellar'
  startedAt: number
  /** credit window W in base units; fixed at startup */
  window: string
  windowTokens: number
  idleCloseMs: number
  /** dishonest-gateway demo: completion tokens are over-reported by this percentage; 0 = honest */
  overreportPct: number
  /** what the gateway prices in: XLM or a classic asset such as USDC (absent from older gateways: XLM) */
  asset?: { code: string; issuer?: string }
  /** every money figure below is in this asset; pass `?asset=CODE` for another */
  shown?: string
  /** the assets with figures to show: accepted ones, and any an existing session holds */
  assets?: { code: string; token: string }[]
  totals: {
    sessions: number
    openSessions: number
    funders: number
    requests: number
    promptTokens: number
    completionTokens: number
    /** consumed across every session */
    consumed: string
    /** paid to the payee by settled channels */
    settled: string
    /** signed by clients in open channels, collected at close */
    pending: string
    /** consumed but not yet signed in open channels (each bounded by W) */
    unsigned: string
    /** deposits held by open channels */
    openDeposits: string
    /** deploys plus closes */
    transactions: number
  }
  /** oldest first; days with no requests are left out */
  byDay: RevenueDay[]
  byModel: RevenueModel[]
  models: OperatorModel[]
  providers: { id: string; label: string; enabled: boolean; hint?: string }[]
  /** most recent first */
  sessions: OperatorSession[]
}

/** POST /v1/admin/models: change one model. `reset` drops every change made here. */
export interface ModelUpdate {
  model: string
  enabled?: boolean
  priceIn1k?: string
  priceOut1k?: string
  reset?: boolean
}
