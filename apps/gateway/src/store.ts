import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { SessionStatus } from '@meter/protocol'

export interface SessionRow {
  id: string
  channel: string
  funder: string
  commitment_pubkey: string
  token: string
  deposit: string
  consumed: string
  signed: string
  last_signature: string | null
  status: SessionStatus
  /** JSON {modelId: {in1k, out1k}} fixed at open, in the channel's asset */
  prices: string
  /** credit window W in the channel's asset, fixed at open; null = the gateway's window (sessions from before assets) */
  credit_window: string | null
  created_at: number
  last_activity_at: number
  close_tx: string | null
  paid: string | null
  refunded: string | null
}

export interface RequestRow {
  id: string
  session_id: string
  model: string
  prompt_tokens: number
  completion_tokens: number
  cost: string
  consumed_after: string
  signed_after: string
  finish_reason: string
  started_at: number
  ended_at: number
  /** the signed receipt as JSON; null when the gateway has no signing key or the row predates receipts */
  receipt?: string | null
}

export interface ModelOverrideRow {
  model: string
  /** null = keep the configured price */
  price_in_1k: string | null
  price_out_1k: string | null
  /** 1 = served, 0 = paused */
  enabled: number
  updated_at: number
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL UNIQUE,
  funder TEXT NOT NULL,
  commitment_pubkey TEXT NOT NULL,
  token TEXT NOT NULL,
  deposit TEXT NOT NULL,
  consumed TEXT NOT NULL,
  signed TEXT NOT NULL,
  last_signature TEXT,
  status TEXT NOT NULL,
  prices TEXT NOT NULL,
  credit_window TEXT,
  created_at INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL,
  close_tx TEXT,
  paid TEXT,
  refunded TEXT
);
CREATE TABLE IF NOT EXISTS commitments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  amount TEXT NOT NULL,
  signature TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  model TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL,
  completion_tokens INTEGER NOT NULL,
  cost TEXT NOT NULL,
  consumed_after TEXT NOT NULL,
  signed_after TEXT NOT NULL,
  finish_reason TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  receipt TEXT
);
CREATE TABLE IF NOT EXISTS prices (
  model TEXT PRIMARY KEY,
  price_in_1k TEXT NOT NULL,
  price_out_1k TEXT NOT NULL,
  backend TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS model_overrides (
  model TEXT PRIMARY KEY,
  price_in_1k TEXT,
  price_out_1k TEXT,
  enabled INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS commitments_session ON commitments(session_id);
CREATE INDEX IF NOT EXISTS requests_session ON requests(session_id);
CREATE INDEX IF NOT EXISTS sessions_funder ON sessions(funder);
`

/** SQLite store. Amounts are decimal strings; callers handle them as bigint. */
export class Store {
  readonly db: Database.Database

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new Database(path)
    this.db.pragma('journal_mode = WAL')
    // Durability: a commitment acknowledged to the client must survive a crash (NF-4).
    this.db.pragma('synchronous = FULL')
    this.db.exec(SCHEMA)
    // databases from before per-asset windows
    const cols = this.db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]
    if (!cols.some((c) => c.name === 'credit_window')) this.db.exec('ALTER TABLE sessions ADD COLUMN credit_window TEXT')
    // databases from before receipts
    const reqCols = this.db.prepare('PRAGMA table_info(requests)').all() as { name: string }[]
    if (!reqCols.some((c) => c.name === 'receipt')) this.db.exec('ALTER TABLE requests ADD COLUMN receipt TEXT')
  }

  setPrices(rows: { model: string; in1k: bigint; out1k: bigint; backend: string }[]): void {
    const stmt = this.db.prepare('INSERT OR REPLACE INTO prices (model, price_in_1k, price_out_1k, backend) VALUES (?, ?, ?, ?)')
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM prices').run()
      for (const r of rows) stmt.run(r.model, r.in1k.toString(), r.out1k.toString(), r.backend)
    })()
  }

  insertSession(s: SessionRow): void {
    this.db
      .prepare(
        `INSERT INTO sessions (id, channel, funder, commitment_pubkey, token, deposit, consumed, signed, last_signature, status, prices, credit_window, created_at, last_activity_at, close_tx, paid, refunded)
         VALUES (@id, @channel, @funder, @commitment_pubkey, @token, @deposit, @consumed, @signed, @last_signature, @status, @prices, @credit_window, @created_at, @last_activity_at, @close_tx, @paid, @refunded)`,
      )
      .run(s)
  }

  getSession(id: string): SessionRow | undefined {
    return this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined
  }

  getSessionByChannel(channel: string): SessionRow | undefined {
    return this.db.prepare('SELECT * FROM sessions WHERE channel = ?').get(channel) as SessionRow | undefined
  }

  listOpenSessions(): SessionRow[] {
    return this.db.prepare("SELECT * FROM sessions WHERE status IN ('open', 'closing')").all() as SessionRow[]
  }

  /** Persist a verified commitment and raise `signed` atomically, before the client is acknowledged. */
  saveCommitment(sessionId: string, amount: bigint, signature: string, now: number): void {
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO commitments (session_id, amount, signature, received_at) VALUES (?, ?, ?, ?)').run(sessionId, amount.toString(), signature, now)
      this.db.prepare('UPDATE sessions SET signed = ?, last_signature = ?, last_activity_at = ? WHERE id = ?').run(amount.toString(), signature, now, sessionId)
    })()
  }

  updateConsumed(sessionId: string, consumed: bigint, now: number): void {
    this.db.prepare('UPDATE sessions SET consumed = ?, last_activity_at = ? WHERE id = ?').run(consumed.toString(), now, sessionId)
  }

  setStatus(sessionId: string, status: SessionStatus): void {
    this.db.prepare('UPDATE sessions SET status = ? WHERE id = ?').run(status, sessionId)
  }

  markClosed(sessionId: string, closeTx: string | null, paid: bigint, refunded: bigint): void {
    this.db.prepare("UPDATE sessions SET status = 'closed', close_tx = ?, paid = ?, refunded = ? WHERE id = ?").run(closeTx, paid.toString(), refunded.toString(), sessionId)
  }

  insertRequest(r: RequestRow): void {
    this.db
      .prepare(
        `INSERT INTO requests (id, session_id, model, prompt_tokens, completion_tokens, cost, consumed_after, signed_after, finish_reason, started_at, ended_at, receipt)
         VALUES (@id, @session_id, @model, @prompt_tokens, @completion_tokens, @cost, @consumed_after, @signed_after, @finish_reason, @started_at, @ended_at, @receipt)`,
      )
      .run({ ...r, receipt: r.receipt ?? null })
  }

  /** A request's signed receipt, as stored (JSON), or null. */
  receipt(requestId: string): string | null {
    const row = this.db.prepare('SELECT receipt FROM requests WHERE id = ?').get(requestId) as { receipt: string | null } | undefined
    return row?.receipt ?? null
  }

  /** Every signed receipt of a session, oldest first. */
  sessionReceipts(sessionId: string): string[] {
    const rows = this.db.prepare('SELECT receipt FROM requests WHERE session_id = ? AND receipt IS NOT NULL ORDER BY ended_at, rowid').all(sessionId) as { receipt: string }[]
    return rows.map((r) => r.receipt)
  }

  /** `consumed` adds only sessions in `token` (when given): money in different assets is never summed. */
  totals(token?: string): { sessions: number; closed: number; tokens: number; commitments: number; consumed: bigint } {
    const sessions = this.db.prepare('SELECT consumed, status, token FROM sessions').all() as { consumed: string; status: string; token: string }[]
    const tokens = (this.db.prepare('SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS n FROM requests').get() as { n: number }).n
    const commitments = (this.db.prepare('SELECT COUNT(*) AS n FROM commitments').get() as { n: number }).n
    return {
      sessions: sessions.length,
      closed: sessions.filter((r) => r.status === 'closed').length,
      tokens,
      commitments,
      consumed: sessions.filter((r) => !token || r.token === token).reduce((sum, r) => sum + BigInt(r.consumed), 0n),
    }
  }

  latestSession(): SessionRow | undefined {
    return this.db.prepare('SELECT * FROM sessions ORDER BY last_activity_at DESC, created_at DESC LIMIT 1').get() as SessionRow | undefined
  }

  sessionTokens(sessionId: string): number {
    return (this.db.prepare('SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS n FROM requests WHERE session_id = ?').get(sessionId) as { n: number }).n
  }

  /** Operator changes to models: prices and pauses that override the configuration. */
  modelOverrides(): ModelOverrideRow[] {
    return this.db.prepare('SELECT * FROM model_overrides').all() as ModelOverrideRow[]
  }

  setModelOverride(r: ModelOverrideRow): void {
    this.db
      .prepare('INSERT OR REPLACE INTO model_overrides (model, price_in_1k, price_out_1k, enabled, updated_at) VALUES (@model, @price_in_1k, @price_out_1k, @enabled, @updated_at)')
      .run(r)
  }

  deleteModelOverride(model: string): void {
    this.db.prepare('DELETE FROM model_overrides WHERE model = ?').run(model)
  }

  /** Most recent sessions, any funder. */
  recentSessions(limit = 100, token?: string): SessionRow[] {
    return (token
      ? this.db.prepare('SELECT * FROM sessions WHERE token = ? ORDER BY created_at DESC LIMIT ?').all(token, limit)
      : this.db.prepare('SELECT * FROM sessions ORDER BY created_at DESC LIMIT ?').all(limit)) as SessionRow[]
  }

  /** Every session's money columns and status, for totals. */
  sessionLedger(token?: string): Pick<SessionRow, 'id' | 'funder' | 'status' | 'deposit' | 'consumed' | 'signed' | 'paid' | 'refunded' | 'token'>[] {
    const cols = 'SELECT id, funder, status, deposit, consumed, signed, paid, refunded, token FROM sessions'
    return (token ? this.db.prepare(`${cols} WHERE token = ?`).all(token) : this.db.prepare(cols).all()) as Pick<SessionRow, 'id' | 'funder' | 'status' | 'deposit' | 'consumed' | 'signed' | 'paid' | 'refunded' | 'token'>[]
  }

  /** Every token an existing session holds. */
  heldTokens(): string[] {
    return (this.db.prepare('SELECT DISTINCT token FROM sessions').all() as { token: string }[]).map((r) => r.token)
  }

  /** Every request's usage, streamed (no full copy in memory). */
  allRequests(): IterableIterator<Pick<RequestRow, 'session_id' | 'model' | 'prompt_tokens' | 'completion_tokens' | 'cost' | 'ended_at'>> {
    return this.db.prepare('SELECT session_id, model, prompt_tokens, completion_tokens, cost, ended_at FROM requests').iterate() as IterableIterator<Pick<RequestRow, 'session_id' | 'model' | 'prompt_tokens' | 'completion_tokens' | 'cost' | 'ended_at'>>
  }

  /** Sessions funded by one account, most recent first. */
  sessionsByFunder(funder: string, limit = 200): SessionRow[] {
    return this.db.prepare('SELECT * FROM sessions WHERE funder = ? ORDER BY created_at DESC LIMIT ?').all(funder, limit) as SessionRow[]
  }

  /** Every request made in the given sessions. */
  requestsForSessions(ids: string[]): Pick<RequestRow, 'session_id' | 'model' | 'prompt_tokens' | 'completion_tokens' | 'cost' | 'ended_at'>[] {
    if (!ids.length) return []
    const marks = ids.map(() => '?').join(',')
    return this.db
      .prepare(`SELECT session_id, model, prompt_tokens, completion_tokens, cost, ended_at FROM requests WHERE session_id IN (${marks}) ORDER BY ended_at`)
      .all(...ids) as Pick<RequestRow, 'session_id' | 'model' | 'prompt_tokens' | 'completion_tokens' | 'cost' | 'ended_at'>[]
  }

  countRequests(sessionId: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM requests WHERE session_id = ?').get(sessionId) as { n: number }).n
  }

  close(): void {
    this.db.close()
  }
}
