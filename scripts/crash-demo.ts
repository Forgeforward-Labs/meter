/**
 * Crash-recovery demo on Stellar testnet: `pnpm demo:crash`.
 *
 * 1. Starts a real gateway process (Stellar channels, mock model, a fresh SQLite file).
 * 2. Opens a channel and streams a long answer through the official OpenAI SDK.
 * 3. Kills the gateway with SIGKILL mid-answer, after it has acknowledged commitments.
 * 4. Shows what survived on disk: the highest signed amount S and that its signature is kept.
 * 5. Restarts the gateway on the same database. The session is still open at the same S,
 *    and the agent carries on with another question on the same channel.
 * 6. Closes on-chain: the gateway is paid exactly what the agent signed, the rest is refunded.
 *
 * The gateway can lose at most one credit window of unpaid tokens in a crash; the agent
 * loses nothing it did not sign for. Needs `pnpm testnet:setup` (or `pnpm demo`) first.
 * Env: CRASH_PORT (default 8797).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import OpenAI from 'openai'
import { Keypair } from '@stellar/stellar-sdk'
import { getChannelState } from '@stellar/mpp/channel/server'
import { DEFAULT_MODELS, Store } from '@meter/gateway'
import { fromBaseUnits, loadTokenizer, type NetworkId } from '@meter/protocol'
import { DEFAULT_RPC, MeterClient, stellarChannelOpener } from '@meter/sdk'
import { explorer, readEnv } from './env'

const ROOT = resolve(import.meta.dirname, '..')
const env = readEnv()
for (const k of ['GATEWAY_PUBLIC_KEY', 'GATEWAY_SECRET_KEY', 'AGENT_SECRET_KEY', 'CHANNEL_WASM_HASH']) {
  if (!env[k]) throw new Error(`${k} missing: run pnpm testnet:setup`)
}
const network = (env.NETWORK || 'stellar:testnet') as NetworkId
if (network !== 'stellar:testnet') throw new Error('the crash demo runs on testnet only')
const rpcUrl = env.RPC_URL || DEFAULT_RPC[network]
const port = process.env.CRASH_PORT ?? '8797'
const GW = `http://localhost:${port}`
const DB_PATH = join(mkdtempSync(join(tmpdir(), 'meter-crash-')), 'meter.db')
const DEPOSIT = 20_000_000n // 2 XLM
const model = DEFAULT_MODELS[0]!.id

const step = (msg: string) => console.log(`\n▸ ${msg}`)
const xlm = (v: bigint) => `${fromBaseUnits(v)} XLM`

// ---- the gateway, as its own process ----
// Only what the gateway needs is passed on: no model API keys, so it serves the mock model.
const pass = ['GATEWAY_PUBLIC_KEY', 'GATEWAY_SECRET_KEY', 'CHANNEL_WASM_HASH', 'RPC_URL', 'TOKEN_CONTRACT']
const gatewayEnv: Record<string, string> = {
  PATH: process.env.PATH ?? '',
  ...Object.fromEntries(pass.filter((k) => env[k]).map((k) => [k, env[k]!])),
  NETWORK: network,
  CHANNEL_MODE: 'stellar',
  PORT: port,
  DB_PATH,
  MOCK_TOKEN_MS: '40',
  LOG_LEVEL: 'warn',
  // nothing listens there, so a local Ollama is not picked up
  OLLAMA_BASE_URL: 'http://127.0.0.1:9/v1',
}

let gateway: ChildProcess | null = null
async function startGateway(label: string): Promise<ChildProcess> {
  // node itself runs the server (no tsx wrapper process), so SIGKILL hits the process holding the port.
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/gateway/src/server.ts'], { cwd: ROOT, env: gatewayEnv, stdio: ['ignore', 'pipe', 'pipe'] })
  const prefix = (c: Buffer) => c.toString().split('\n').filter(Boolean).map((l) => `    [${label}] ${l}`).join('\n')
  child.stdout?.on('data', (c: Buffer) => console.log(prefix(c)))
  child.stderr?.on('data', (c: Buffer) => console.error(prefix(c)))
  gateway = child
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`${label} exited with code ${child.exitCode}`)
    const up = await fetch(`${GW}/healthz`).then((r) => r.ok, () => false)
    if (up) {
      console.log(`  ${label} up on ${GW} (pid ${child.pid}), database ${DB_PATH}`)
      return child
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`${label} did not start within 30 s`)
}

function stopGateway(sig: NodeJS.Signals): Promise<void> {
  const g = gateway
  if (!g || g.exitCode !== null || g.signalCode !== null) return Promise.resolve()
  return new Promise((r) => {
    g.once('exit', () => r())
    g.kill(sig)
  })
}
process.on('exit', () => {
  if (gateway && gateway.exitCode === null && gateway.signalCode === null) gateway.kill('SIGKILL')
})

await loadTokenizer()
const t0 = Date.now()

step('start the gateway (real Stellar channels, mock model)')
await startGateway('gateway #1')

step('open a channel and stream a long answer')
const agent = Keypair.fromSecret(env.AGENT_SECRET_KEY!)
const commits: bigint[] = []
const errors: Error[] = []
let crashAt = 0 // commitments acknowledged before the kill
const meter = new MeterClient({
  gatewayUrl: GW,
  opener: stellarChannelOpener({ funder: agent, network, rpcUrl, refundWaitingPeriod: 17_280 }),
  guard: { budget: DEPOSIT, maxPriceOut1k: 50_000n, payees: [env.GATEWAY_PUBLIC_KEY!] },
  onCommit: (amount) => {
    commits.push(amount)
    console.log(`  signed S=${amount} (${xlm(amount)})`)
  },
  onError: (e) => errors.push(e),
})
const l = await meter.openSession({ deposit: DEPOSIT })
console.log(`  deploy  ${explorer('tx', l.deployTx)}`)
console.log(`  channel ${explorer('contract', l.channel)}`)
const ai = new OpenAI({ baseURL: meter.baseURL, apiKey: 'none', fetch: meter.fetch, maxRetries: 0 })

// About 400 tokens at 40 ms each: long enough to be killed partway, with several commitments signed.
const killAfter = 3
let chunks = 0
let crashed = false
try {
  const s = await ai.chat.completions.create({ model, stream: true, messages: [{ role: 'user', content: 'Explain how the payment channel settles. repeat:4' }] })
  for await (const c of s) {
    if (c.choices[0]?.delta?.content) chunks++
    if (!crashed && commits.length >= killAfter) {
      crashed = true
      crashAt = commits.length
      step(`SIGKILL the gateway mid-answer (${chunks} chunks in, U=${l.U}, S=${l.S})`)
      await stopGateway('SIGKILL')
      console.log('  gateway #1 killed: no shutdown handler ran, nothing was flushed')
    }
  }
} catch (e) {
  if (!crashed) throw e
  console.log(`  the agent's stream broke off: ${(e as Error).message}`)
}
if (!crashed) throw new Error('the answer finished before the gateway was killed; nothing was demonstrated')
const signedBeforeCrash = l.S
const consumedBeforeCrash = l.U

step('what survived on disk')
const disk = new Store(DB_PATH)
const row = disk.getSession(l.sessionId)
disk.close()
if (!row) throw new Error('session row missing after the crash')
console.log(`  session ${row.status}, signed S=${row.signed}, consumed U=${row.consumed}, signature kept: ${row.last_signature ? 'yes' : 'no'}`)
console.log(`  agent's own count: U=${consumedBeforeCrash}; unsigned and at risk for the gateway: ${consumedBeforeCrash - BigInt(row.signed)} (at most one credit window)`)

step('restart the gateway on the same database')
await startGateway('gateway #2')
const view = (await (await fetch(`${GW}/v1/sessions/${l.sessionId}`)).json()) as { status: string; signed: string; consumed: string }
console.log(`  session ${view.status} at S=${view.signed}: the gateway picked it up from SQLite`)

step('the agent carries on with the same channel')
const r = await ai.chat.completions.create({ model, stream: true, messages: [{ role: 'user', content: 'Why Stellar?' }] })
let after = 0
for await (const c of r) after += c.choices[0]?.delta?.content ? 1 : 0
console.log(`  answered in ${after} chunks, U=${l.U}, S=${l.S}`)

step('close on-chain')
const settled = await meter.closeSession()
console.log(`  close   ${explorer('tx', settled.txHash ?? 'none')}`)
const closed = await getChannelState({ channel: l.channel, network, rpcUrl })
await stopGateway('SIGTERM')

const checks: [string, boolean][] = [
  ['the gateway was killed after acknowledging commitments', crashAt >= 1 && signedBeforeCrash > 0n],
  ['the highest acknowledged commitment was on disk after the crash', BigInt(row.signed) === signedBeforeCrash && row.last_signature !== null && row.status === 'open'],
  ['the restarted gateway resumed the session at the same S', view.status === 'open' && BigInt(view.signed) === signedBeforeCrash],
  ['the session kept working after the restart', after > 0 && l.S > signedBeforeCrash],
  ['the close paid exactly what the agent signed', settled.txHash !== null && settled.paid === l.S],
  ['the rest of the deposit was refunded', settled.refunded === DEPOSIT - settled.paid && closed.balance === 0n],
  ['no client errors', errors.length === 0],
]
console.log('')
for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
console.log(`\npaid ${xlm(settled.paid)} · refunded ${xlm(settled.refunded)} · 2 transactions · ${((Date.now() - t0) / 1000).toFixed(1)} s`)
if (errors.length) console.error(errors.map((e) => e.message))
process.exit(checks.every(([, ok]) => ok) ? 0 : 1)
