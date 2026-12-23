import { describe, expect, it } from 'vitest'
import { Keypair, Networks, StrKey, hash, scValToNative, xdr } from '@stellar/stellar-sdk'
// symbol_short!("chancmmt") in the contract; constant in @stellar/mpp dist/channel/commitment.js (not exported)
const MPP_DOMAIN = 'chancmmt'
import { COMMITMENT_DOMAIN, commitmentBytes, signCommitment, verifyCommitment } from '../src'

// Mirrors @stellar/mpp's assertCommitmentBinds (dist/channel/commitment.js, v0.7.1), which is not exported.
function assertCommitmentBinds(bytes: Uint8Array, e: { channel: string; amount: bigint; network: 'stellar:testnet' | 'stellar:pubnet' }) {
  const d = scValToNative(xdr.ScVal.fromXDR(Buffer.from(bytes))) as Record<string, unknown>
  if (d.domain !== MPP_DOMAIN) throw new Error('domain')
  if (d.channel !== e.channel) throw new Error('channel')
  if (BigInt(d.amount as bigint) !== e.amount) throw new Error('amount')
  const net = hash(Buffer.from(e.network === 'stellar:testnet' ? Networks.TESTNET : Networks.PUBLIC))
  if (!(d.network instanceof Uint8Array) || Buffer.compare(Buffer.from(d.network), net) !== 0) throw new Error('network')
}

const channel = StrKey.encodeContract(Buffer.alloc(32, 7))

describe('commitment bytes', () => {
  it('uses the same domain separator as @stellar/mpp', () => {
    expect(COMMITMENT_DOMAIN).toBe(MPP_DOMAIN)
  })

  it('match the format @stellar/mpp checks before signing', () => {
    for (const amount of [0n, 1n, 123_456_789n, 2n ** 70n]) {
      const bytes = commitmentBytes(channel, amount, 'stellar:testnet')
      expect(() => assertCommitmentBinds(bytes, { channel, amount, network: 'stellar:testnet' })).not.toThrow()
      expect(() => assertCommitmentBinds(bytes, { channel, amount: amount + 1n, network: 'stellar:testnet' })).toThrow()
      expect(() => assertCommitmentBinds(bytes, { channel, amount, network: 'stellar:pubnet' })).toThrow()
    }
  })

  it('sign / verify, and bind to channel, amount and network', () => {
    const k = Keypair.random()
    const sig = signCommitment(k, channel, 500n, 'stellar:testnet')
    expect(verifyCommitment(k.publicKey(), commitmentBytes(channel, 500n, 'stellar:testnet'), sig)).toBe(true)
    expect(verifyCommitment(k.publicKey(), commitmentBytes(channel, 501n, 'stellar:testnet'), sig)).toBe(false)
    expect(verifyCommitment(k.publicKey(), commitmentBytes(channel, 500n, 'stellar:pubnet'), sig)).toBe(false)
    const other = StrKey.encodeContract(Buffer.alloc(32, 8))
    expect(verifyCommitment(k.publicKey(), commitmentBytes(other, 500n, 'stellar:testnet'), sig)).toBe(false)
    expect(verifyCommitment(Keypair.random().publicKey(), commitmentBytes(channel, 500n, 'stellar:testnet'), sig)).toBe(false)
    expect(verifyCommitment(k.publicKey(), commitmentBytes(channel, 500n, 'stellar:testnet'), 'zz')).toBe(false)
  })
})
