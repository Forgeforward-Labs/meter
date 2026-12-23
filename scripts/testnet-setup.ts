/**
 * Testnet setup: creates and Friendbot-funds the gateway and agent accounts,
 * installs the pinned one-way-channel wasm, and writes everything to .env.
 * Safe to re-run: existing keys are kept, the wasm upload is idempotent.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Keypair, rpc } from '@stellar/stellar-sdk'
import { DEFAULT_RPC, friendbot, uploadWasm } from '@meter/sdk'
import { explorer, readEnv, writeEnv } from './env'

const WASM = resolve(import.meta.dirname, '..', 'contracts/one-way-channel/channel.wasm')
const env = readEnv()
const gateway = env.GATEWAY_SECRET_KEY ? Keypair.fromSecret(env.GATEWAY_SECRET_KEY) : Keypair.random()
const agent = env.AGENT_SECRET_KEY ? Keypair.fromSecret(env.AGENT_SECRET_KEY) : Keypair.random()

console.log(`gateway account ${gateway.publicKey()}`)
console.log(`agent account   ${agent.publicKey()}`)
await Promise.all([friendbot(gateway.publicKey()), friendbot(agent.publicKey())])
console.log('funded with Friendbot')
writeEnv({ GATEWAY_PUBLIC_KEY: gateway.publicKey(), GATEWAY_SECRET_KEY: gateway.secret(), AGENT_SECRET_KEY: agent.secret() })

const wasm = readFileSync(WASM)
const expected = createHash('sha256').update(wasm).digest('hex')
const server = new rpc.Server(env.RPC_URL || DEFAULT_RPC['stellar:testnet'])
const up = await uploadWasm(server, gateway, wasm, 'stellar:testnet')
if (up.wasmHash !== expected) throw new Error(`uploaded wasm hash ${up.wasmHash} != sha256 ${expected}`)
console.log(`channel wasm installed ${up.wasmHash}\n  ${explorer('tx', up.txHash)}`)

writeEnv({
  NETWORK: 'stellar:testnet',
  CHANNEL_MODE: 'stellar',
  GATEWAY_PUBLIC_KEY: gateway.publicKey(),
  GATEWAY_SECRET_KEY: gateway.secret(),
  AGENT_SECRET_KEY: agent.secret(),
  CHANNEL_WASM_HASH: up.wasmHash,
})
console.log('wrote .env (git-ignored)')
