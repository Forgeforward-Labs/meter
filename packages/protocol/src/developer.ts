/**
 * Developer dashboard API: what one wallet has spent on a gateway. Amounts are decimal
 * strings of base units (parse with BigInt); times are milliseconds since the epoch.
 */

/** GET /v1/auth?account=G…: a SEP-10 challenge for the wallet to sign (never submitted). */
export interface AuthChallenge {
  transaction: string
  networkPassphrase: string
}

/** POST /v1/auth: the signed challenge in, a bearer token out. */
export interface AuthToken {
  token: string
  account: string
  expiresAt: number
}

export interface DeveloperSession {
  sessionId: string
  channel: string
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
  promptTokens: number
  completionTokens: number
  models: string[]
  /** a response is streaming right now */
  streaming: boolean
}

export interface ModelUsage {
  model: string
  requests: number
  promptTokens: number
  completionTokens: number
  cost: string
}

export interface DayUsage {
  /** UTC date, YYYY-MM-DD */
  day: string
  requests: number
  tokens: number
  cost: string
}

/** GET /v1/me */
/** An asset a dashboard can show: one the gateway accepts or one an existing session holds. */
export interface AssetView {
  code: string
  token: string
}

export interface DeveloperOverview {
  account: string
  network: string
  channelMode: 'local' | 'stellar'
  /** every figure below is in this asset; pass `?asset=CODE` for another */
  asset?: string
  /** the assets with figures to show (`?asset=` takes their code) */
  assets?: AssetView[]
  totals: {
    sessions: number
    openSessions: number
    requests: number
    promptTokens: number
    completionTokens: number
    /** consumed across every session */
    spent: string
    /** paid to the gateway by settled channels */
    settled: string
    /** returned to the wallet by settled channels */
    refunded: string
    /** deposit not yet consumed, in channels still open */
    openRemaining: string
  }
  /** most recent first */
  sessions: DeveloperSession[]
  byModel: ModelUsage[]
  /** oldest first; days with no requests are left out */
  byDay: DayUsage[]
}
