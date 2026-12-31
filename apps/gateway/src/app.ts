import type { StorageCheck } from './storage'
import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { z } from 'zod'
import {
  CommitmentRequest,
  METER_EVENT,
  METER_SESSION_HEADER,
  MeterError,
  NETWORK_PASSPHRASE,
  OpenSessionRequest,
  assetContract,
  convert,
  windowFor,
  type AcceptedAsset,
  type Discovery,
} from '@meter/protocol'
import type { Keypair } from '@stellar/stellar-sdk'
import type { RateSource } from './rates'
import { providerStatus, type Config, type ModelConfig } from './config'
import type { Backend } from './backends/types'
import { backendFor, type Backends } from './backends'
import type { ChannelAdapter } from './channel/types'
import { LocalChannelAdapter } from './channel/local'
import type { Logger } from './logger'
import { metered, prepare, type MeterSettings } from './meter'
import { SessionManager } from './sessions'
import { WalletAuth } from './auth'
import { RateLimiter, StreamSlots } from './limits'
import { getConnInfo } from '@hono/node-server/conninfo'
import { ModelRegistry } from './models'
import { adminGuard, operatorOverview } from './operator'
import type { Store } from './store'

export interface AppDeps {
  cfg: Config
  models: ModelConfig[]
  store: Store
  channels: ChannelAdapter
  /** backend for models that name none */
  backend: Backend
  /** per-model backends (Ollama, OpenRouter, …); defaults to `{ default: backend }` */
  backends?: Omit<Backends, 'default'>
  log: Logger
  payee: string
  /** whether DB_PATH survives a restart (from checkStorage) */
  storage?: StorageCheck
  /** exchange rates for ASSETS after the first; without one only the pricing asset is offered */
  rates?: RateSource
  /** the payee's key: signs a receipt for every answer. Without it (or if it is not the payee's) no receipts. */
  signer?: Keypair
}

const ChatRequest = z
  .object({
    model: z.string(),
    messages: z.array(z.object({ role: z.string(), content: z.unknown().optional() }).passthrough()).min(1),
    stream: z.boolean().optional(),
    max_tokens: z.number().int().positive().optional(),
    max_completion_tokens: z.number().int().positive().optional(),
    temperature: z.number().optional(),
    stream_options: z.object({ include_usage: z.boolean().optional() }).optional(),
  })
  .passthrough()

function fail(c: Context, e: unknown, log: Logger): Response {
  if (e instanceof MeterError) {
    if (e.retryAfter !== undefined) c.header('retry-after', String(e.retryAfter))
    return c.json(e.toBody(), e.status as 400)
  }
  if (e instanceof z.ZodError) return c.json({ error: { code: 'bad_request', message: e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') } }, 400)
  log.error({ err: (e as Error).message }, 'unhandled')
  return c.json({ error: { code: 'internal', message: 'internal error' } }, 500)
}

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw new MeterError('bad_request', 'body must be JSON')
  }
  return schema.parse(raw)
}

export function createApp(d: AppDeps) {
  const { cfg, log } = d
  const startedAt = Date.now()
  // Configured models plus the operator's saved price changes and pauses.
  const registry = new ModelRegistry(d.models, d.store)
  const maxOut = registry.all().reduce((m, x) => (x.priceOut1k > m ? x.priceOut1k : m), 0n)
  const settings: MeterSettings = {
    window: windowFor(cfg.WINDOW_TOKENS, maxOut),
    interval: cfg.METER_INTERVAL,
    pauseMs: cfg.PAUSE_TIMEOUT_MS,
    overreportPct: cfg.DISHONEST_OVERREPORT_PCT,
  }
  // Receipts are signed by the payee key only, so anyone can check them against discovery's payee.
  const receipts = d.signer && d.signer.publicKey() === d.payee ? { key: d.signer, network: cfg.NETWORK } : undefined
  if (d.signer && !receipts) log.warn('GATEWAY_SECRET_KEY is not the payee key: answers will carry no receipts')
  /**
   * Every asset channels may hold, with this moment's prices in it: the pricing asset as
   * configured, the others converted at the live exchange rate (rounded up). Built per
   * request, since prices and rates both change while the gateway runs.
   */
  const accepted = (): AcceptedAsset[] =>
    cfg.ASSETS.map((a, i) => {
      const base = { code: a.code, ...(a.issuer ? { issuer: a.issuer } : {}), token: assetContract(a, cfg.NETWORK) }
      const models = registry.active()
      const price = (m: ModelConfig, conv: (x: bigint) => bigint) => ({ id: m.id, priceIn1k: conv(m.priceIn1k).toString(), priceOut1k: conv(m.priceOut1k).toString(), backend: modelBackend(m).name })
      if (i === 0) return { ...base, models: models.map((m) => price(m, (x) => x)), window: settings.window.toString(), minDeposit: cfg.MIN_DEPOSIT.toString(), available: true }
      const q = d.rates?.rate(a) ?? { reason: 'no exchange rate source' }
      if (!('rate' in q)) return { ...base, models: [], window: '0', minDeposit: '0', available: false, reason: q.reason }
      const conv = (x: bigint) => convert(x, q.rate)
      const out = models.reduce((m, x) => (conv(x.priceOut1k) > m ? conv(x.priceOut1k) : m), 0n)
      return { ...base, models: models.map((m) => price(m, conv)), window: windowFor(cfg.WINDOW_TOKENS, out).toString(), minDeposit: conv(cfg.MIN_DEPOSIT).toString(), rate: q.rate, available: true }
    })
  /** Assets with figures for a dashboard: accepted ones, and any an existing session holds; `?asset=CODE` picks one. */
  const viewAssets = (): { code: string; token: string }[] => {
    const list = cfg.ASSETS.map((a) => ({ code: a.code, token: assetContract(a, cfg.NETWORK) }))
    for (const t of d.store.heldTokens()) if (!list.some((x) => x.token === t)) list.push({ code: `${t.slice(0, 4)}…${t.slice(-4)}`, token: t })
    return list
  }
  const shownAsset = (code: string | undefined) => {
    const list = viewAssets()
    return list.find((a) => a.code === code) ?? list[0]!
  }
  if (settings.overreportPct > 0 && cfg.NETWORK === 'stellar:pubnet') throw new Error('DISHONEST_OVERREPORT_PCT is a testnet demo and is refused on pubnet')
  if (settings.overreportPct > 0) log.warn({ pct: settings.overreportPct }, 'DISHONEST demo mode: over-reporting completion tokens')
  const mgr = new SessionManager({
    store: d.store,
    channels: d.channels,
    log,
    payee: d.payee,
    terms: (token) => {
      const a = accepted().find((x) => x.token === token)
      if (!a) throw new MeterError('channel_mismatch', `channel token ${token} is not an asset this gateway accepts (${cfg.ASSETS.map((x) => x.code).join(', ')})`)
      if (!a.available) throw new MeterError('asset_unavailable', `${a.code} is not accepted right now: ${a.reason ?? 'no exchange rate'}`)
      return { code: a.code, prices: Object.fromEntries(a.models.map((m) => [m.id, { in1k: m.priceIn1k, out1k: m.priceOut1k }])), window: BigInt(a.window), minDeposit: BigInt(a.minDeposit) }
    },
    defaultWindow: settings.window,
    minRefundWait: cfg.MIN_REFUND_WAIT_LEDGERS,
  })
  const opens = new RateLimiter(cfg.SESSION_OPEN_PER_MIN)
  const signIns = new RateLimiter(30)
  const chatsPerIp = new RateLimiter(cfg.CHAT_PER_MIN)
  const chatsPerSession = new RateLimiter(cfg.CHAT_SESSION_PER_MIN)
  const slots = new StreamSlots(cfg.CHAT_SESSION_CONCURRENCY, cfg.CHAT_MAX_ACTIVE)
  const auth = new WalletAuth({ networkPassphrase: NETWORK_PASSPHRASE[cfg.NETWORK], ...(cfg.AUTH_SECRET ? { secret: cfg.AUTH_SECRET } : {}) })
  /** SEP-10 home and web-auth domain: the host the client reached, the same for challenge and answer. */
  const authDomain = (c: Context) => new URL(c.req.url).host
  /** Rate-limit key: the proxy-added X-Forwarded-For entry when TRUST_PROXY is set, else the socket address. */
  const clientIp = (c: Context): string => {
    if (cfg.TRUST_PROXY) {
      const hops = c.req.header('x-forwarded-for')?.split(',').map((s) => s.trim()).filter(Boolean)
      if (hops?.length) return hops[hops.length - 1]!
    }
    try {
      return getConnInfo(c).remote.address ?? 'local'
    } catch {
      return 'local' // in-process requests (tests) have no socket
    }
  }
  const app = new Hono()
  // No allowHeaders list: Hono reflects the requested headers, so SDKs that add their own (OpenAI's x-stainless-*) work from browsers.
  app.use('*', cors({ origin: cfg.CORS_ORIGIN, exposeHeaders: ['x-meter-consumed', 'x-meter-signed', 'retry-after'] }))

  const backends: Backends = { ...d.backends, default: d.backend }
  const modelBackend = (m: ModelConfig | undefined) => backendFor(backends, m)
  const servedBackends = [...new Set(registry.all().map((m) => modelBackend(m).name))]
  const backendOf = (id: string) => {
    const m = registry.get(id)
    return m ? modelBackend(m).name : 'unknown'
  }
  /** Built per request: the operator can pause models and change prices while the gateway runs. */
  const buildDiscovery = (): Discovery => {
    const active = registry.active()
    const backendNames = [...new Set(active.map((m) => modelBackend(m).name))]
    return {
      version: 1,
      payee: d.payee,
      network: cfg.NETWORK,
      token: cfg.TOKEN_CONTRACT,
      decimals: 7,
      asset: cfg.ASSET,
      ...(cfg.ASSETS.length > 1 ? { assets: accepted() } : {}),
      models: active.map((m) => ({ id: m.id, priceIn1k: m.priceIn1k.toString(), priceOut1k: m.priceOut1k.toString(), backend: modelBackend(m).name })),
      providers: providerStatus(backendNames),
      window: settings.window.toString(),
      windowTokens: cfg.WINDOW_TOKENS,
      meterInterval: cfg.METER_INTERVAL,
      minDeposit: cfg.MIN_DEPOSIT.toString(),
      channelMode: d.channels.mode,
      backend:
        active.length === 1 && backendNames[0] !== 'mock'
          ? `${backendNames[0]}:${active[0]?.upstream ?? 'default'}`
          : backendNames.join(', '),
      channelWasmHash: d.channels.wasmHash,
    }
  }

  app.get('/.well-known/meter', (c) => c.json(buildDiscovery()))
  app.get('/healthz', (c) => c.json({ ok: true, durableStore: d.storage?.durable ?? null }))
  app.get('/v1/stats', (c) => c.json({ channelMode: d.channels.mode, durableStore: d.storage?.durable ?? null, ...mgr.stats(cfg.TOKEN_CONTRACT) }))
  app.get('/v1/models', (c) =>
    c.json({ object: 'list', data: registry.active().map((m) => ({ id: m.id, object: 'model', created: 0, owned_by: 'meter' })) }),
  )

  app.post('/v1/sessions', async (c) => {
    try {
      opens.check(clientIp(c), 'too many session opens')
      const req = await body(c, OpenSessionRequest)
      const rt = await mgr.open(req.channel, req.commitmentKey, req.zeroSignature)
      const v = mgr.view(rt)
      const asset = cfg.ASSETS.find((a) => assetContract(a, cfg.NETWORK) === rt.row.token)
      // The terms this session is billed at, in its own asset: the client prices and checks against these.
      return c.json({
        sessionId: v.sessionId, deposit: v.deposit, signed: v.signed, consumed: v.consumed,
        asset: asset?.code ?? null,
        window: rt.W.toString(),
        prices: Object.fromEntries([...rt.prices].map(([id, p]) => [id, { in1k: p.in1k.toString(), out1k: p.out1k.toString() }])),
      })
    } catch (e) {
      return fail(c, e, log)
    }
  })

  // Receipts name the conversation only by hashes, so they are public to whoever has the id.
  app.get('/v1/receipts/:id', (c) => {
    const r = d.store.receipt(c.req.param('id'))
    if (!r) return c.json({ error: { code: 'receipt_not_found', message: 'no receipt for this request' } }, 404)
    return c.json(JSON.parse(r) as unknown)
  })
  app.get('/v1/sessions/:id/receipts', (c) => {
    try {
      const id = mgr.get(c.req.param('id')).id
      return c.json({ receipts: d.store.sessionReceipts(id).map((r) => JSON.parse(r) as unknown) })
    } catch (e) {
      return fail(c, e, log)
    }
  })

  app.get('/v1/sessions/:id', (c) => {
    try {
      return c.json(mgr.view(mgr.get(c.req.param('id'))))
    } catch (e) {
      return fail(c, e, log)
    }
  })

  app.post('/v1/sessions/:id/commitments', async (c) => {
    try {
      const rt = mgr.get(c.req.param('id'))
      const req = await body(c, CommitmentRequest)
      const r = await mgr.commit(rt, BigInt(req.amount), req.signature)
      return c.json({ signed: r.signed.toString(), consumed: r.consumed.toString() })
    } catch (e) {
      return fail(c, e, log)
    }
  })

  app.post('/v1/sessions/:id/close', async (c) => {
    try {
      const rt = mgr.get(c.req.param('id'))
      const r = await mgr.close(rt)
      return c.json({ txHash: r.txHash, paid: r.paid.toString(), refunded: r.refunded.toString() })
    } catch (e) {
      return fail(c, e, log)
    }
  })

  // Developer dashboard: sign in with the funding wallet, then read what it spent and close its channels.
  app.get('/v1/auth', (c) => {
    try {
      signIns.check(clientIp(c), 'too many sign-in attempts')
      return c.json(auth.challenge(c.req.query('account') ?? '', authDomain(c)))
    } catch (e) {
      return fail(c, e, log)
    }
  })

  app.post('/v1/auth', async (c) => {
    try {
      signIns.check(clientIp(c), 'too many sign-in attempts')
      const req = await body(c, z.object({ transaction: z.string().min(1).max(10_000) }))
      return c.json(auth.exchange(req.transaction, authDomain(c)))
    } catch (e) {
      return fail(c, e, log)
    }
  })

  app.get('/v1/me', (c) => {
    try {
      const account = auth.account(c.req.header('authorization'))
      const assets = viewAssets()
      const shown = shownAsset(c.req.query('asset'))
      return c.json({ ...mgr.developer(account, shown.token), network: cfg.NETWORK, channelMode: d.channels.mode, ...(assets.length > 1 ? { assets, asset: shown.code } : {}) })
    } catch (e) {
      return fail(c, e, log)
    }
  })

  app.post('/v1/me/sessions/:id/close', async (c) => {
    try {
      const account = auth.account(c.req.header('authorization'))
      const row = d.store.getSession(c.req.param('id'))
      // Someone else's session looks the same as a missing one.
      if (!row || row.funder !== account) throw new MeterError('session_not_found', 'unknown session')
      const r = await mgr.close(mgr.get(row.id))
      return c.json({ txHash: r.txHash, paid: r.paid.toString(), refunded: r.refunded.toString() })
    } catch (e) {
      return fail(c, e, log)
    }
  })

  // Operator dashboard: Authorization: Bearer <ADMIN_TOKEN>. Failed attempts are rate limited per IP.
  const checkAdmin = adminGuard(cfg.ADMIN_TOKEN)
  const adminFailures = new RateLimiter(20)
  app.use('/v1/admin/*', async (c, next) => {
    try {
      checkAdmin(c.req.header('authorization'))
    } catch (e) {
      if (e instanceof MeterError && e.code === 'unauthorized' && adminFailures.take(clientIp(c)) > 0) {
        return fail(c, new MeterError('rate_limited', 'too many failed admin attempts'), log)
      }
      return fail(c, e, log)
    }
    await next()
  })

  app.get('/v1/admin/overview', (c) => {
    try {
      return c.json(
        operatorOverview({
          store: d.store,
          mgr,
          models: registry,
          backendOf,
          base: {
            payee: d.payee,
            network: cfg.NETWORK,
            channelMode: d.channels.mode,
            startedAt,
            window: settings.window.toString(),
            windowTokens: cfg.WINDOW_TOKENS,
            idleCloseMs: cfg.IDLE_CLOSE_MS,
            overreportPct: settings.overreportPct,
            asset: cfg.ASSET,
            providers: providerStatus(servedBackends),
          },
          assets: viewAssets(),
          shown: shownAsset(c.req.query('asset')),
        }),
      )
    } catch (e) {
      return fail(c, e, log)
    }
  })

  app.post('/v1/admin/sessions/:id/close', async (c) => {
    try {
      const r = await mgr.close(mgr.get(c.req.param('id')))
      log.info({ session: c.req.param('id') }, 'closed by operator')
      return c.json({ txHash: r.txHash, paid: r.paid.toString(), refunded: r.refunded.toString() })
    } catch (e) {
      return fail(c, e, log)
    }
  })

  app.post('/v1/admin/close-idle', async (c) => {
    try {
      const req = await body(c, z.object({ idleMs: z.number().int().min(0).max(30 * 86_400_000) }))
      const closed = await mgr.closeIdle(req.idleMs)
      log.info({ idleMs: req.idleMs, closed }, 'idle sessions closed by operator')
      return c.json({ closed })
    } catch (e) {
      return fail(c, e, log)
    }
  })

  // Dishonest-gateway demo: new requests over-report completion tokens by `pct` (0 = honest).
  app.post('/v1/admin/dishonest', async (c) => {
    try {
      const req = await body(c, z.object({ pct: z.number().int().min(0).max(100) }))
      if (req.pct > 0 && cfg.NETWORK === 'stellar:pubnet') throw new MeterError('forbidden', 'the dishonest demo is refused on pubnet')
      settings.overreportPct = req.pct
      log.warn({ pct: req.pct }, req.pct > 0 ? 'DISHONEST demo mode on' : 'dishonest demo mode off')
      return c.json({ overreportPct: settings.overreportPct })
    } catch (e) {
      return fail(c, e, log)
    }
  })

  app.post('/v1/admin/models', async (c) => {
    try {
      const req = await body(
        c,
        z.object({ model: z.string().min(1), enabled: z.boolean().optional(), priceIn1k: z.string().optional(), priceOut1k: z.string().optional(), reset: z.boolean().optional() }),
      )
      const m = registry.update(req)
      log.info({ model: m.id, enabled: m.enabled, in1k: m.priceIn1k.toString(), out1k: m.priceOut1k.toString() }, 'model changed by operator')
      return c.json({ id: m.id, enabled: m.enabled, priceIn1k: m.priceIn1k.toString(), priceOut1k: m.priceOut1k.toString(), overridden: m.overridden })
    } catch (e) {
      return fail(c, e, log)
    }
  })

  app.post('/v1/chat/completions', async (c) => {
    let release = () => {}
    try {
      chatsPerIp.check(clientIp(c), 'too many chat requests from this address')
      const sid = c.req.header(METER_SESSION_HEADER)
      if (!sid) throw new MeterError('session_not_found', `missing ${METER_SESSION_HEADER} header`)
      const rt = mgr.get(sid)
      chatsPerSession.check(rt.id, 'too many chat requests for this session')
      release = slots.acquire(rt.id)
      const req = await body(c, ChatRequest)
      const model = registry.get(req.model)
      if (model && !model.enabled) throw new MeterError('model_not_found', `model ${req.model} is paused by the operator`)
      const input = {
        model: req.model,
        upstreamModel: model?.upstream,
        messages: req.messages,
        maxTokens: req.max_completion_tokens ?? req.max_tokens,
        temperature: req.temperature,
      }
      const p = prepare(rt, input, settings)
      mgr.touch(rt)
      const created = Math.floor(Date.now() / 1000)
      const deps = { mgr, store: d.store, backend: modelBackend(model), log, receipts }

      if (!req.stream) {
        // Non-streaming: the client cannot sign mid-response, so generation stops at the window.
        const ac = new AbortController()
        c.req.raw.signal.addEventListener('abort', () => ac.abort(), { once: true })
        const it = metered(deps, rt, input, p, { ...settings, pauseMs: 0 }, ac.signal)
        let text = ''
        let last = null
        for (;;) {
          const r = await it.next()
          if (r.done) break
          if (r.value.type === 'delta') text += r.value.text
          else last = r.value.event
        }
        release()
        const ev = last!
        // the upstream failed before any output: no answer and, with the prompt released, no charge
        if (ev.finishReason === 'error' && !text) throw new MeterError('upstream_error', 'the model failed before answering; nothing was charged')
        c.header('x-meter-consumed', ev.u)
        c.header('x-meter-signed', ev.s)
        return c.json({
          id: p.requestId,
          object: 'chat.completion',
          created,
          model: req.model,
          choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: ev.finishReason ?? 'stop' }],
          usage: { prompt_tokens: ev.tokens.prompt, completion_tokens: ev.tokens.completion, total_tokens: ev.tokens.prompt + ev.tokens.completion },
          meter: ev,
        })
      }

      const ac = new AbortController()
      const enc = new TextEncoder()
      const chunk = (delta: Record<string, unknown>, finish: string | null) =>
        `data: ${JSON.stringify({ id: p.requestId, object: 'chat.completion.chunk', created, model: req.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      const it = metered(deps, rt, input, p, settings, ac.signal)
      let first = true
      let cancelled = false
      const stream = new ReadableStream<Uint8Array>({
        async pull(ctrl) {
          try {
            const r = await it.next()
            if (r.done) {
              release()
              ctrl.enqueue(enc.encode('data: [DONE]\n\n'))
              ctrl.close()
              return
            }
            const y = r.value
            if (y.type === 'delta') {
              ctrl.enqueue(enc.encode(chunk(first ? { role: 'assistant', content: y.text } : { content: y.text }, null)))
              first = false
            } else {
              const ev = y.event
              if (ev.final) {
                ctrl.enqueue(enc.encode(chunk({}, ev.finishReason ?? 'stop')))
                if (req.stream_options?.include_usage) {
                  ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ id: p.requestId, object: 'chat.completion.chunk', created, model: req.model, choices: [], usage: { prompt_tokens: ev.tokens.prompt, completion_tokens: ev.tokens.completion, total_tokens: ev.tokens.prompt + ev.tokens.completion } })}\n\n`))
                }
              }
              ctrl.enqueue(enc.encode(`event: ${METER_EVENT}\ndata: ${JSON.stringify(ev)}\n\n`))
            }
          } catch (e) {
            release()
            // The client went away while a chunk was in flight: nothing to report.
            if (cancelled) return
            log.error({ err: (e as Error).message }, 'stream failed')
            ctrl.error(e)
          }
        },
        async cancel() {
          cancelled = true
          ac.abort()
          await it.return('stop').catch(() => undefined)
          release()
        },
      })
      return new Response(stream, {
        headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' },
      })
    } catch (e) {
      release()
      return fail(c, e, log)
    }
  })

  // Development only: a fake chain so the full flow runs without testnet.
  if (d.channels instanceof LocalChannelAdapter) {
    const local = d.channels
    const DevChannel = z.object({ funder: z.string().default('GLOCALFUNDER'), commitmentKey: z.string(), deposit: z.string().regex(/^\d+$/), token: z.string().optional() })
    app.post('/dev/channels', async (c) => {
      try {
        const req = await body(c, DevChannel)
        const r = local.create({ funder: req.funder, recipient: d.payee, token: req.token ?? cfg.TOKEN_CONTRACT, deposit: BigInt(req.deposit), commitmentKey: req.commitmentKey })
        return c.json(r)
      } catch (e) {
        return fail(c, e, log)
      }
    })
    app.get('/dev/channels/:id', (c) => {
      const ch = local.get(c.req.param('id'))
      if (!ch) return c.json({ error: { code: 'session_not_found', message: 'unknown channel' } }, 404)
      return c.json({ ...ch, balance: ch.balance.toString(), payouts: ch.payouts ? { recipient: ch.payouts.recipient.toString(), funder: ch.payouts.funder.toString() } : null })
    })
  }

  return { app, mgr, settings, discovery: buildDiscovery(), models: registry }
}
