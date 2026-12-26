/**
 * One-command demo: `pnpm demo`.
 *
 * 1. Creates the gateway and agent testnet accounts (kept in .env) and funds
 *    any that do not exist yet with Friendbot.
 * 2. Installs the pinned one-way-channel wasm unless the network already has it.
 * 3. Starts the gateway (real Stellar channels, mock model) and the web console,
 *    and stops both on Ctrl-C.
 *
 * Flags: --upstream keeps the model backend from .env (e.g. Ollama) instead of the mock.
 * Env: PORT (gateway, default 8787), WEB_PORT (default 5173).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Keypair, rpc } from '@stellar/stellar-sdk'
import { DEFAULT_RPC, friendbot, uploadWasm } from '@meter/sdk'
import { explorer, readEnv, writeEnv } from './env'

const ROOT = resolve(import.meta.dirname, '..')
const WASM = resolve(ROOT, 'contracts/one-way-channel/channel.wasm')
const useUpstream = process.argv.includes('--upstream')
const env = readEnv()
const port = process.env.PORT ?? '8787'
const webPort = process.env.WEB_PORT ?? '5173'
const server = new rpc.Server(env.RPC_URL || DEFAULT_RPC['stellar:testnet'])

const step = (msg: string) => console.log(`\n▸ ${msg}`)

// ---- 1. accounts ----
step('testnet accounts')
const gateway = env.GATEWAY_SECRET_KEY ? Keypair.fromSecret(env.GATEWAY_SECRET_KEY) : Keypair.random()
const agent = env.AGENT_SECRET_KEY ? Keypair.fromSecret(env.AGENT_SECRET_KEY) : Keypair.random()
writeEnv({ GATEWAY_PUBLIC_KEY: gateway.publicKey(), GATEWAY_SECRET_KEY: gateway.secret(), AGENT_SECRET_KEY: agent.secret() })
// Operator dashboard token: made once, kept in .env, never printed.
if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 24) writeEnv({ ADMIN_TOKEN: randomBytes(24).toString('base64url') })
for (const [name, kp] of [['gateway', gateway], ['agent', agent]] as const) {
  const exists = await server.getAccount(kp.publicKey()).then(() => true, () => false)
  if (!exists) await friendbot(kp.publicKey())
  console.log(`  ${name.padEnd(8)} ${kp.publicKey()} ${exists ? '(exists)' : '(funded by Friendbot)'}`)
}

// ---- 2. contract wasm ----
step('one-way-channel contract')
const wasm = readFileSync(WASM)
const wasmHash = createHash('sha256').update(wasm).digest('hex')
const installed = await server.getContractWasmByHash(wasmHash, 'hex').then(() => true, () => false)
if (installed) {
  console.log(`  already installed ${wasmHash}`)
} else {
  const up = await uploadWasm(server, gateway, wasm, 'stellar:testnet')
  if (up.wasmHash !== wasmHash) throw new Error(`uploaded wasm hash ${up.wasmHash} != sha256 ${wasmHash}`)
  console.log(`  installed ${wasmHash}\n  ${explorer('tx', up.txHash)}`)
}
writeEnv({ NETWORK: 'stellar:testnet', CHANNEL_MODE: 'stellar', CHANNEL_WASM_HASH: wasmHash })

// ---- 3. gateway + web ----
step(`gateway (stellar channels, ${useUpstream ? 'model from .env' : 'mock model'}) and web console`)
const children: ChildProcess[] = []
const run = (name: string, args: string[], extra: Record<string, string>) => {
  const child = spawn('pnpm', args, { cwd: ROOT, env: { ...process.env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  const prefix = (chunk: Buffer) => chunk.toString().split('\n').filter(Boolean).map((l) => `  [${name}] ${l}`).join('\n')
  child.stdout?.on('data', (c: Buffer) => console.log(prefix(c)))
  child.stderr?.on('data', (c: Buffer) => console.error(prefix(c)))
  child.on('exit', (code) => {
    if (!stopping) {
      console.error(`\n${name} exited (${code ?? 'signal'}); stopping the demo`)
      stop(1)
    }
  })
  children.push(child)
}

let stopping = false
function stop(code = 0) {
  if (stopping) return
  stopping = true
  // Each child leads its own process group: signal the group so pnpm's own children stop too.
  for (const c of children) if (c.exitCode === null && c.pid) try { process.kill(-c.pid, 'SIGTERM') } catch { /* already gone */ }
  process.exitCode = code
  setTimeout(() => process.exit(code), 500).unref()
}
process.on('SIGINT', () => stop())
process.on('SIGTERM', () => stop())

// Env set here wins over .env: Node's --env-file never overrides existing variables.
run('gateway', ['--filter', '@meter/gateway', 'start'], {
  PORT: port,
  NETWORK: 'stellar:testnet',
  CHANNEL_MODE: 'stellar',
  GATEWAY_PUBLIC_KEY: gateway.publicKey(),
  GATEWAY_SECRET_KEY: gateway.secret(),
  CHANNEL_WASM_HASH: wasmHash,
  ...(useUpstream ? {} : { MODEL_BACKEND: 'mock' }),
})

const gatewayUrl = `http://localhost:${port}`
const webUrl = `http://localhost:${webPort}`
if (!(await waitFor(`${gatewayUrl}/healthz`))) fail('gateway did not come up within 30 s')

run('web', ['--filter', '@meter/web', 'exec', 'vite', '--port', webPort, '--strictPort'], {
  VITE_METER_URL: gatewayUrl,
  VITE_METER_PAYEES: gateway.publicKey(),
})
if (!(await waitFor(webUrl))) fail('web console did not come up within 30 s')

console.log(`
  Meter demo is running on Stellar testnet
  console   ${webUrl}/#console
  operator  ${webUrl}/#operator   (token: ADMIN_TOKEN in .env)
  gateway   ${gatewayUrl}/.well-known/meter
  payee     ${explorer('account', gateway.publicKey())}

  The console funds a throwaway browser wallet with Friendbot, deploys a channel,
  streams metered answers and settles with one close transaction.
  Headless agent in another terminal: pnpm demo:agent
  Ctrl-C to stop.
`)

async function waitFor(url: string, ms = 30_000): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (stopping) return false
    if (await fetch(url).then((r) => r.ok, () => false)) return true
    await new Promise((r) => setTimeout(r, 300))
  }
  return false
}

function fail(msg: string): never {
  if (!stopping) console.error(msg)
  stop(1)
  return process.exit(1)
}
