import { Address, Keypair, Operation, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from '@stellar/stellar-sdk'
import { NETWORK_PASSPHRASE, type NetworkId } from '@meter/protocol'
import type { ChannelOpener } from './openers'

export const DEFAULT_RPC: Record<NetworkId, string> = {
  'stellar:testnet': 'https://soroban-testnet.stellar.org',
  'stellar:pubnet': 'https://soroban-rpc.mainnet.stellar.gateway.fm',
}

/** Retry transient RPC failures (rate limits, busy preflight queue) with backoff. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 6): Promise<T> {
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn()
    } catch (e) {
      last = e
      const msg = String((e as { message?: string })?.message ?? e)
      if (!/queue full|retry later|429|503|502|timeout|ECONNRESET|fetch failed/i.test(msg)) throw e
      await new Promise((r) => setTimeout(r, 1000 * 2 ** i))
    }
  }
  throw last
}

export interface Submitted {
  hash: string
  returnValue: xdr.ScVal | undefined
}

/** Simulate, sign, submit one Soroban operation and wait for it to land. */
export async function submitOp(
  server: rpc.Server,
  signer: Keypair,
  op: xdr.Operation,
  network: NetworkId,
  opts: { timeoutMs?: number } = {},
): Promise<Submitted> {
  const account = await withRetry(() => server.getAccount(signer.publicKey()))
  const tx = new TransactionBuilder(account, { fee: '1000000', networkPassphrase: NETWORK_PASSPHRASE[network] })
    .addOperation(op)
    .setTimeout(120)
    .build()
  const prepared = await withRetry(() => server.prepareTransaction(tx))
  prepared.sign(signer)
  const sent = await withRetry(() => server.sendTransaction(prepared))
  if (sent.status !== 'PENDING') throw new Error(`sendTransaction ${sent.status}: ${JSON.stringify(sent.errorResult ?? '')}`)
  const deadline = Date.now() + (opts.timeoutMs ?? 60_000)
  for (;;) {
    const r = await withRetry(() => server.getTransaction(sent.hash))
    if (r.status === rpc.Api.GetTransactionStatus.SUCCESS) return { hash: sent.hash, returnValue: r.returnValue }
    if (r.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`transaction ${sent.hash} failed`)
    if (Date.now() > deadline) throw new Error(`transaction ${sent.hash} not confirmed in time`)
    await new Promise((res) => setTimeout(res, 1000))
  }
}

/** Upload contract wasm; returns its hash (hex). Idempotent on-chain. */
export async function uploadWasm(server: rpc.Server, signer: Keypair, wasm: Uint8Array, network: NetworkId): Promise<{ wasmHash: string; txHash: string }> {
  const r = await submitOp(server, signer, Operation.uploadContractWasm({ wasm }), network)
  const hash = r.returnValue ? Buffer.from(r.returnValue.bytes()).toString('hex') : ''
  return { wasmHash: hash, txHash: r.hash }
}

export interface StellarOpenerOptions {
  /** funding account: pays the deposit and the deploy fee */
  funder: Keypair
  network: NetworkId
  rpcUrl?: string
  /** installed one-way-channel wasm hash (hex); defaults to discovery.channelWasmHash */
  wasmHash?: string
  /** ledgers the funder must wait after close_start before refund (~5 s each). Default 17280 (~1 day). */
  refundWaitingPeriod?: number
}

/**
 * Deploys the one-way-channel contract with the deposit in one transaction:
 * __constructor(token, from, commitment_key, to, amount, refund_waiting_period).
 */
export function stellarChannelOpener(o: StellarOpenerOptions): ChannelOpener {
  const server = new rpc.Server(o.rpcUrl ?? DEFAULT_RPC[o.network])
  return {
    async open(p) {
      const wasmHash = o.wasmHash ?? p.discovery.channelWasmHash
      if (!wasmHash) throw new Error('no channel wasm hash: pass wasmHash or use a gateway that publishes channelWasmHash')
      if (p.discovery.network !== o.network) throw new Error(`gateway is on ${p.discovery.network}, opener on ${o.network}`)
      const op = Operation.createCustomContract({
        address: new Address(o.funder.publicKey()),
        wasmHash: Buffer.from(wasmHash, 'hex'),
        salt: Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32))),
        constructorArgs: [
          new Address(p.token).toScVal(),
          new Address(o.funder.publicKey()).toScVal(),
          xdr.ScVal.scvBytes(Keypair.fromPublicKey(p.commitmentKey).rawPublicKey()),
          new Address(p.recipient).toScVal(),
          nativeToScVal(p.deposit, { type: 'i128' }),
          nativeToScVal(o.refundWaitingPeriod ?? 17_280, { type: 'u32' }),
        ],
      })
      const r = await submitOp(server, o.funder, op, o.network)
      if (!r.returnValue) throw new Error('deploy returned no contract address')
      return { channel: scValToNative(r.returnValue) as string, txHash: r.hash }
    },
  }
}

/** Fund a testnet account with Friendbot. */
export async function friendbot(publicKey: string): Promise<void> {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(publicKey)}`)
  if (!res.ok && !(await res.text()).includes('createAccountAlreadyExist')) throw new Error(`friendbot failed: ${res.status}`)
}
