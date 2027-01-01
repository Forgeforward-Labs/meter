/**
 * USDC and XLM channels end to end on Stellar testnet (pnpm e2e:usdc), against a gateway set up
 * like the hosted one: ASSETS=XLM,USDC, priced in USDC. One funder starts with only Friendbot
 * XLM and pays in USDC: 2 streamed completions, close, and the USDC balances checked on-chain.
 * A second funder pays in XLM at the live exchange rate. Every answer's signed receipt is checked.
 *
 * Both accounts are throwaway: the payee gets a USDC trustline, the funder adds one and buys
 * its deposit with XLM on the testnet exchange (one classic transaction). Then the session is
 * the usual two: deploy with the USDC deposit, and one close. Needs CHANNEL_WASM_HASH from
 * `pnpm testnet:setup`; the model is mocked.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import OpenAI from 'openai'
import { Account, Address, Contract, Keypair, TransactionBuilder, rpc, scValToNative } from '@stellar/stellar-sdk'
import { getChannelState } from '@stellar/mpp/channel/server'
import { ConfigSchema, DEFAULT_MODELS, LiveRates, MockBackend, StellarChannelAdapter, Store, createApp, createLogger } from '@meter/gateway'
import { NETWORK_PASSPHRASE, fromBaseUnits, loadTokenizer, rateText, type Discovery, type ReceiptCheck } from '@meter/protocol'
import { DEFAULT_RPC, MeterClient, acquireAsset, assetHolding, friendbot, stellarChannelOpener, withRetry } from '@meter/sdk'
import { explorer, readEnv } from './env'

await loadTokenizer()
const env = readEnv()
if (!env.CHANNEL_WASM_HASH) throw new Error('CHANNEL_WASM_HASH missing: run pnpm testnet:setup')

const payee = Keypair.random()
const funder = Keypair.random()
const cfg = ConfigSchema.parse({
  ...env,
  // as hosted: both accepted, prices in USDC (the default when USDC is listed)
  ASSET: '',
  ASSETS: 'XLM,USDC',
  TOKEN_CONTRACT: '',
  CHANNEL_MODE: 'stellar',
  GATEWAY_PUBLIC_KEY: payee.publicKey(),
  GATEWAY_SECRET_KEY: payee.secret(),
  MOCK_TOKEN_MS: '5',
  LOG_LEVEL: 'warn',
  DB_PATH: join(mkdtempSync(join(tmpdir(), 'meter-usdc-')), 'meter.db'),
})
const rpcUrl = cfg.RPC_URL ?? DEFAULT_RPC[cfg.NETWORK]
const server = new rpc.Server(rpcUrl)
const usdc = cfg.ASSET
const results: [string, boolean][] = []
const check = (name: string, ok: boolean) => {
  results.push([name, ok])
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
}

/** USDC held by any address (account or contract), read from the asset contract. */
async function usdcBalance(holder: string): Promise<bigint> {
  const tx = new TransactionBuilder(new Account(funder.publicKey(), '0'), { fee: '100', networkPassphrase: NETWORK_PASSPHRASE[cfg.NETWORK] })
    .addOperation(new Contract(cfg.TOKEN_CONTRACT).call('balance', new Address(holder).toScVal()))
    .setTimeout(30)
    .build()
  const sim = await withRetry(() => server.simulateTransaction(tx))
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error('balance simulation failed')
  return BigInt(scValToNative(sim.result.retval) as bigint)
}

console.log(`USDC contract ${cfg.TOKEN_CONTRACT}`)
await Promise.all([friendbot(payee.publicKey()), friendbot(funder.publicKey())])
const trust = await acquireAsset(payee, usdc, 0n, cfg.NETWORK)
console.log(`payee   trustline ${explorer('tx', trust.hash ?? 'none')}`)

const DEPOSIT = 20_000_000n // 2 USDC
const got = await acquireAsset(funder, usdc, DEPOSIT, cfg.NETWORK)
console.log(`funder  trustline + bought ${fromBaseUnits(got.bought)} USDC for at most ${fromBaseUnits(got.spentMax)} XLM · ${explorer('tx', got.hash ?? 'none')}`)
const held = await assetHolding(funder.publicKey(), usdc, cfg.NETWORK)
check('funder holds the deposit in USDC after one funding transaction', held.trusted && held.balance >= DEPOSIT)

const channels = new StellarChannelAdapter({ network: cfg.NETWORK, rpcUrl, gatewaySecret: payee.secret(), wasmHash: cfg.CHANNEL_WASM_HASH ?? null })
const store = new Store(cfg.DB_PATH)
const rates = new LiveRates({ pricing: cfg.ASSET, accepted: cfg.ASSETS.slice(1), network: cfg.NETWORK, maxAgeMs: cfg.RATE_MAX_AGE_MS })
await rates.refresh()
const { app } = createApp({ cfg, models: DEFAULT_MODELS, store, channels, backend: new MockBackend(cfg.MOCK_TOKEN_MS), log: createLogger('warn'), payee: payee.publicKey(), rates, signer: payee })
const GW = 'http://meter.local'
const inproc = (async (input: RequestInfo | URL, init?: RequestInit) => app.fetch(new Request(input, init))) as typeof fetch

const discovery = (await (await inproc(`${GW}/.well-known/meter`)).json()) as Discovery
check('discovery announces USDC and its contract', discovery.asset?.code === 'USDC' && discovery.token === cfg.TOKEN_CONTRACT)

const fundBefore = await usdcBalance(funder.publicKey())
const errors: Error[] = []
const receipts: ReceiptCheck[][] = []
const meter = new MeterClient({
  gatewayUrl: GW,
  fetch: inproc,
  opener: stellarChannelOpener({ funder, network: cfg.NETWORK, rpcUrl, refundWaitingPeriod: 17_280 }),
  guard: { budget: DEPOSIT, maxPriceOut1k: 50_000n, payees: [payee.publicKey()] },
  onError: (e) => errors.push(e),
  onReceipt: (_b, c) => receipts.push(c),
})
const l = await meter.openSession({ deposit: DEPOSIT })
console.log(`deploy  ${explorer('tx', l.deployTx)}`)
console.log(`channel ${explorer('contract', l.channel)}`)
const opened = await getChannelState({ channel: l.channel, network: cfg.NETWORK, rpcUrl })
check('the channel holds the USDC deposit', opened.token === cfg.TOKEN_CONTRACT && opened.balance === DEPOSIT)

const ai = new OpenAI({ baseURL: meter.baseURL, apiKey: 'none', fetch: meter.fetch, maxRetries: 0 })
for (const q of ['What is a payment channel?', 'Why Stellar?']) {
  const s = await ai.chat.completions.create({ model: DEFAULT_MODELS[0]!.id, stream: true, messages: [{ role: 'user', content: q }] })
  for await (const chunk of s) void chunk
  console.log(`   U=${l.U} S=${l.S}`)
}
const settled = await meter.closeSession()
console.log(`close   ${explorer('tx', settled.txHash ?? 'none')}`)

const closed = await getChannelState({ channel: l.channel, network: cfg.NETWORK, rpcUrl })
const payeeAfter = await usdcBalance(payee.publicKey())
const fundAfter = await usdcBalance(funder.publicKey())
check('the close paid the gateway exactly what the client signed, in USDC', settled.paid === l.S && payeeAfter === l.S)
check('the rest of the deposit came back to the funder in USDC', fundAfter === fundBefore - l.S && settled.refunded === DEPOSIT - l.S)
check('the channel is empty', closed.balance === 0n)
check('no client errors', errors.length === 0)
console.log(`paid ${fromBaseUnits(l.S)} USDC for ${l.promptTokens + l.completionTokens} tokens, refunded ${fromBaseUnits(settled.refunded)} USDC`)

// The same gateway, paid in XLM at the live rate.
const xlm = discovery.assets?.find((a) => a.code === 'XLM')
check('discovery offers XLM at a live rate', !!xlm?.available && !!xlm.rate)
if (xlm?.rate) console.log(`rate    1 USDC = ${rateText(xlm.rate)} XLM`)
const funder2 = Keypair.random()
await friendbot(funder2.publicKey())
const D2 = BigInt(xlm!.minDeposit)
const meter2 = new MeterClient({
  gatewayUrl: GW,
  fetch: inproc,
  opener: stellarChannelOpener({ funder: funder2, network: cfg.NETWORK, rpcUrl, refundWaitingPeriod: 17_280 }),
  guard: { budget: D2, maxPriceOut1k: BigInt(xlm!.models[0]!.priceOut1k), maxPriceIn1k: BigInt(xlm!.models[0]!.priceIn1k) * 2n, payees: [payee.publicKey()] },
  onError: (e) => errors.push(e),
  onReceipt: (_b, c) => receipts.push(c),
})
const l2 = await meter2.openSession({ deposit: D2, asset: 'XLM' })
console.log(`deploy  ${explorer('tx', l2.deployTx)} (XLM, ${fromBaseUnits(D2)} XLM)`)
const ai2 = new OpenAI({ baseURL: meter2.baseURL, apiKey: 'none', fetch: meter2.fetch, maxRetries: 0 })
const s2 = await ai2.chat.completions.create({ model: DEFAULT_MODELS[0]!.id, stream: true, messages: [{ role: 'user', content: 'What is a payment channel?' }] })
for await (const chunk of s2) void chunk
const settled2 = await meter2.closeSession()
console.log(`close   ${explorer('tx', settled2.txHash ?? 'none')}`)
const closed2 = await getChannelState({ channel: l2.channel, network: cfg.NETWORK, rpcUrl })
check('the XLM channel holds the XLM token', closed2.token !== cfg.TOKEN_CONTRACT)
check('the XLM close paid what the client signed and refunded the rest', settled2.paid === l2.S && settled2.refunded === D2 - l2.S && closed2.balance === 0n)
console.log(`paid ${fromBaseUnits(l2.S)} XLM, refunded ${fromBaseUnits(settled2.refunded)} XLM`)

check('every answer had a signed receipt that checks out', receipts.length === 3 && receipts.every((c) => c.every((x) => x.ok === true)))
check('no client errors (after XLM)', errors.length === 0)
rates.stop()

store.close()
const failed = results.filter(([, ok]) => !ok)
console.log(`\n${results.length - failed.length}/${results.length} PASS`)
process.exit(failed.length ? 1 : 0)
