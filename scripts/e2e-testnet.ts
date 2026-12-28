/**
 * End-to-end on Stellar testnet (pnpm e2e:testnet):
 * deploy a one-way-channel with a deposit, 3 metered completions through the
 * official OpenAI SDK (2 streamed, 1 not), close, and assert the result on-chain.
 * Then a second channel that is opened and closed without a request: the zero
 * commitment given at open must settle it with the whole deposit refunded.
 * Then a channel against the gateway in dishonest mode (over-reporting by 25%):
 * the client must refuse to sign, and the close must settle only the honest amount.
 * Last, a channel the gateway never hears of: the funder recovers it alone, with
 * close_start, the refund waiting period (1 ledger here), then refund.
 * Needs `pnpm testnet:setup` first. The gateway runs in-process with the real
 * Stellar channel adapter; only the model is mocked.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import OpenAI from 'openai'
import { Address, Keypair, rpc, scValToNative, Contract, TransactionBuilder, Account } from '@stellar/stellar-sdk'
import { getChannelState } from '@stellar/mpp/channel/server'
import { ConfigSchema, DEFAULT_MODELS, MockBackend, StellarChannelAdapter, Store, createApp, createLogger } from '@meter/gateway'
import { NETWORK_PASSPHRASE, fromBaseUnits, loadTokenizer } from '@meter/protocol'
import { DEFAULT_RPC, MeterClient, OverReportError, readChannel, refundState, startRefund, stellarChannelOpener, withRetry, withdrawRefund, type Settled } from '@meter/sdk'
import { explorer, readEnv } from './env'

await loadTokenizer()
const env = readEnv()
for (const k of ['GATEWAY_PUBLIC_KEY', 'GATEWAY_SECRET_KEY', 'AGENT_SECRET_KEY', 'CHANNEL_WASM_HASH']) {
  if (!env[k]) throw new Error(`${k} missing: run pnpm testnet:setup`)
}
const cfg = ConfigSchema.parse({ ...env, CHANNEL_MODE: 'stellar', MOCK_TOKEN_MS: '5', LOG_LEVEL: 'warn', DB_PATH: join(mkdtempSync(join(tmpdir(), 'meter-e2e-')), 'meter.db') })
const rpcUrl = cfg.RPC_URL ?? DEFAULT_RPC[cfg.NETWORK]
const server = new rpc.Server(rpcUrl)
const agent = Keypair.fromSecret(env.AGENT_SECRET_KEY!)

async function tokenBalance(holder: string): Promise<bigint> {
  const tx = new TransactionBuilder(new Account(agent.publicKey(), '0'), { fee: '100', networkPassphrase: NETWORK_PASSPHRASE[cfg.NETWORK] })
    .addOperation(new Contract(cfg.TOKEN_CONTRACT).call('balance', new Address(holder).toScVal()))
    .setTimeout(30)
    .build()
  const sim = await withRetry(() => server.simulateTransaction(tx))
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error('balance simulation failed')
  return BigInt(scValToNative(sim.result.retval) as bigint)
}

const channels = new StellarChannelAdapter({ network: cfg.NETWORK, rpcUrl, gatewaySecret: cfg.GATEWAY_SECRET_KEY!, wasmHash: cfg.CHANNEL_WASM_HASH ?? null })
const store = new Store(cfg.DB_PATH)
const { app, settings } = createApp({ cfg, models: DEFAULT_MODELS, store, channels, backend: new MockBackend(cfg.MOCK_TOKEN_MS), log: createLogger('warn'), payee: cfg.GATEWAY_PUBLIC_KEY! })
const GW = 'http://meter.local'
const inproc = (async (input: RequestInfo | URL, init?: RequestInit) => app.fetch(new Request(input, init))) as typeof fetch

const DEPOSIT = 20_000_000n // 2 XLM
const errors: Error[] = []
const meter = new MeterClient({
  gatewayUrl: GW,
  fetch: inproc,
  opener: stellarChannelOpener({ funder: agent, network: cfg.NETWORK, rpcUrl, refundWaitingPeriod: 17_280 }),
  guard: { budget: DEPOSIT, maxPriceOut1k: 50_000n, payees: [cfg.GATEWAY_PUBLIC_KEY!] },
  onError: (e) => errors.push(e),
})

const t0 = Date.now()
const gwBefore = await tokenBalance(cfg.GATEWAY_PUBLIC_KEY!)
const l = await meter.openSession({ deposit: DEPOSIT })
console.log(`deploy  ${explorer('tx', l.deployTx)}`)
console.log(`channel ${explorer('contract', l.channel)}`)
const opened = await getChannelState({ channel: l.channel, network: cfg.NETWORK, rpcUrl })
if (opened.balance !== DEPOSIT) throw new Error(`channel balance ${opened.balance} != deposit ${DEPOSIT}`)

const ai = new OpenAI({ baseURL: meter.baseURL, apiKey: 'none', fetch: meter.fetch, maxRetries: 0 })
const model = DEFAULT_MODELS[0]!.id
for (const [i, q] of ['What is a payment channel?', 'How much does it cost?', 'Why Stellar?'].entries()) {
  const tq = Date.now()
  if (i === 1) {
    const r = await ai.chat.completions.create({ model, messages: [{ role: 'user', content: q }] })
    console.log(`#${i + 1} non-stream · ${r.usage?.completion_tokens} tokens`)
  } else {
    const s = await ai.chat.completions.create({ model, stream: true, messages: [{ role: 'user', content: q }] })
    let n = 0
    for await (const c of s) n += c.choices[0]?.delta?.content ? 1 : 0
    console.log(`#${i + 1} stream · ${n} chunks`)
  }
  console.log(`   U=${l.U} S=${l.S} · ${Date.now() - tq} ms`)
}

const settled = await meter.closeSession()
console.log(`close   ${explorer('tx', settled.txHash ?? 'none')}`)

const closed = await getChannelState({ channel: l.channel, network: cfg.NETWORK, rpcUrl })
const gwAfter = await tokenBalance(cfg.GATEWAY_PUBLIC_KEY!)

// Open and walk away: nothing spent, so the close must refund the whole deposit on-chain.
const idle = new MeterClient({
  gatewayUrl: GW,
  fetch: inproc,
  opener: stellarChannelOpener({ funder: agent, network: cfg.NETWORK, rpcUrl, refundWaitingPeriod: 17_280 }),
  guard: { budget: DEPOSIT, maxPriceOut1k: 50_000n, payees: [cfg.GATEWAY_PUBLIC_KEY!] },
  onError: (e) => errors.push(e),
})
const IDLE_DEPOSIT = 10_000_000n // 1 XLM, the minimum
const li = await idle.openSession({ deposit: IDLE_DEPOSIT })
const idleSettled = await idle.closeSession()
console.log(`idle    ${explorer('tx', idleSettled.txHash ?? 'none')} (opened and closed without a request)`)
const idleClosed = await getChannelState({ channel: li.channel, network: cfg.NETWORK, rpcUrl })

// Dishonest gateway: over-report by 25%. The client signs while the claim is within
// tolerance, then refuses and closes; only what it signed may be settled.
settings.overreportPct = 25
const caught: Error[] = []
let onSettled!: (s: Settled) => void
const liarSettledP = new Promise<Settled>((r) => (onSettled = r))
const victim = new MeterClient({
  gatewayUrl: GW,
  fetch: inproc,
  opener: stellarChannelOpener({ funder: agent, network: cfg.NETWORK, rpcUrl, refundWaitingPeriod: 17_280 }),
  guard: { budget: DEPOSIT, maxPriceOut1k: 50_000n, payees: [cfg.GATEWAY_PUBLIC_KEY!] },
  onError: (e) => caught.push(e),
  onSettled: (s) => onSettled(s),
})
const LIAR_DEPOSIT = 10_000_000n
const lv = await victim.openSession({ deposit: LIAR_DEPOSIT })
const vai = new OpenAI({ baseURL: victim.baseURL, apiKey: 'none', fetch: victim.fetch, maxRetries: 0 })
try {
  const s = await vai.chat.completions.create({ model, stream: true, messages: [{ role: 'user', content: 'Explain payment channels on Stellar in detail, step by step.' }] })
  for await (const chunk of s) void chunk
} catch {
  /* expected: the SDK refuses the over-report and ends the stream */
}
const liarSettled = await liarSettledP
settings.overreportPct = 0
const refusal = caught.find((e): e is OverReportError => e instanceof OverReportError)
console.log(`liar    ${explorer('tx', liarSettled.txHash ?? 'none')} (gateway claimed ${refusal?.claimed.tokens} tokens, client counted ${refusal?.counted.tokens})`)
const liarClosed = await getChannelState({ channel: lv.channel, network: cfg.NETWORK, rpcUrl })

// Gateway gone: a channel nobody will close. The funder starts the refund, waits it out, withdraws.
const discovery = await (await inproc(`${GW}/.well-known/meter`)).json()
const orphan = await stellarChannelOpener({ funder: agent, network: cfg.NETWORK, rpcUrl, refundWaitingPeriod: 1 }).open({
  deposit: 10_000_000n, recipient: cfg.GATEWAY_PUBLIC_KEY!, token: cfg.TOKEN_CONTRACT, commitmentKey: Keypair.random().publicKey(), discovery,
})
const before = refundState(await readChannel(orphan.channel, cfg.NETWORK, { rpcUrl }))
const started = await startRefund(orphan.channel, agent, cfg.NETWORK, { rpcUrl })
let ready = false
for (let i = 0; i < 30 && !ready; i++) {
  ready = refundState(await readChannel(orphan.channel, cfg.NETWORK, { rpcUrl })).kind === 'ready'
  if (!ready) await new Promise((r) => setTimeout(r, 2000))
}
const withdrawn = await withdrawRefund(orphan.channel, agent, cfg.NETWORK, { rpcUrl })
const orphanAfter = await readChannel(orphan.channel, cfg.NETWORK, { rpcUrl })
console.log(`orphan  ${explorer('tx', started.hash)} close_start · ${explorer('tx', withdrawn.hash)} refund`)
const checks: [string, boolean][] = [
  ['no client errors on the honest channels', errors.length === 0],
  ['paid = U (every answer fully signed)', settled.paid === l.U],
  ['refund = D - paid', settled.refunded === DEPOSIT - settled.paid],
  ['channel balance on-chain is 0 after close', closed.balance === 0n],
  // gateway also paid the close tx fee in XLM, so its XLM balance rises by paid minus the fee
  ['gateway received paid minus close fee', gwAfter - gwBefore <= settled.paid && gwAfter - gwBefore > settled.paid - 10_000_000n],
  ['unused channel closes on-chain', idleSettled.txHash !== null],
  ['unused channel pays 0 and refunds the whole deposit', idleSettled.paid === 0n && idleSettled.refunded === IDLE_DEPOSIT && idleClosed.balance === 0n],
  ['dishonest gateway: client refused to sign the over-report', refusal !== undefined],
  ['funder recovers a channel the gateway never closes (close_start, wait, refund)', before.kind === 'open' && ready && orphanAfter.balance === 0n],
  ['dishonest gateway: close settled only what the client signed', liarSettled.txHash !== null && liarSettled.paid === lv.S && liarSettled.refunded === LIAR_DEPOSIT - lv.S && liarClosed.balance === 0n],
]
for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
console.log(`\npaid ${fromBaseUnits(settled.paid)} XLM · refunded ${fromBaseUnits(settled.refunded)} XLM · 2 transactions per channel · ${((Date.now() - t0) / 1000).toFixed(1)} s`)
if (errors.length) console.error(errors)
store.close()
process.exit(checks.every(([, ok]) => ok) ? 0 : 1)
