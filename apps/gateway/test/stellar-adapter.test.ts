import { describe, expect, it } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { commitmentBytes } from '@meter/protocol'
import { StellarChannelAdapter } from '../src/channel/stellar'

const WASM = 'ab'.repeat(32)
const channel = StrKey.encodeContract(Buffer.alloc(32, 7))

/** The adapter with the RPC replaced: counts simulations, and can return wrong bytes. */
class Fake extends StellarChannelAdapter {
  sims = 0
  wasmLookups = 0
  constructor(wasmHash: string | null, private readonly instanceWasm: string | null, private readonly lie = false) {
    super({ network: 'stellar:testnet', gatewaySecret: Keypair.random().secret(), wasmHash })
  }
  protected override async simulateCommitment(ch: string, amount: bigint): Promise<Uint8Array> {
    this.sims++
    return this.lie ? new Uint8Array(32) : commitmentBytes(ch, amount, 'stellar:testnet')
  }
  protected override async instanceWasmHash(): Promise<string | null> {
    this.wasmLookups++
    return this.instanceWasm
  }
}

describe('StellarChannelAdapter.commitmentBytes', () => {
  it('simulates once for a channel running the configured wasm, then uses local bytes', async () => {
    const a = new Fake(WASM, WASM)
    for (const amt of [0n, 100n, 200n, 300n]) expect(await a.commitmentBytes(channel, amt)).toEqual(commitmentBytes(channel, amt, 'stellar:testnet'))
    expect(a.sims).toBe(1)
    expect(a.wasmLookups).toBe(1)
  })

  it('keeps simulating a channel running some other contract', async () => {
    const a = new Fake(WASM, 'cd'.repeat(32))
    for (const amt of [0n, 100n, 200n]) await a.commitmentBytes(channel, amt)
    expect(a.sims).toBe(3)
  })

  it('keeps simulating when no wasm hash is configured', async () => {
    const a = new Fake(null, WASM)
    for (const amt of [0n, 100n]) await a.commitmentBytes(channel, amt)
    expect(a.sims).toBe(2)
  })

  it('refuses bytes that differ from the local encoding, and does not cache the channel', async () => {
    const a = new Fake(WASM, WASM, true)
    await expect(a.commitmentBytes(channel, 100n)).rejects.toThrow(/differ/)
    await expect(a.commitmentBytes(channel, 200n)).rejects.toThrow(/differ/)
    expect(a.sims).toBe(2)
  })
})
