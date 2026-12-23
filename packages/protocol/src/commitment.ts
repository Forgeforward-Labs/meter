import { Address, Keypair, Networks, hash, xdr } from '@stellar/stellar-sdk'
import type { NetworkId } from './schema'

/** Domain separator the one-way-channel contract embeds in every commitment. */
export const COMMITMENT_DOMAIN = 'chancmmt'

export const NETWORK_PASSPHRASE: Record<NetworkId, string> = {
  'stellar:testnet': Networks.TESTNET,
  'stellar:pubnet': Networks.PUBLIC,
}

/**
 * The bytes the one-way-channel contract's `prepare_commitment(amount)` returns:
 * the XDR of an ScVal map { amount: i128, channel: Address, domain: Symbol, network: BytesN<32> }
 * with keys in sorted order. Both sides can compute this locally; the gateway also
 * cross-checks against an on-chain simulation in stellar mode.
 */
export function commitmentBytes(channel: string, amount: bigint, network: NetworkId): Uint8Array {
  if (amount < 0n) throw new RangeError('amount must be >= 0')
  const lo = amount & 0xffffffffffffffffn
  const hi = amount >> 64n
  const entry = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v })
  const map = xdr.ScVal.scvMap([
    entry('amount', xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: xdr.Int64.fromString(hi.toString()), lo: xdr.Uint64.fromString(lo.toString()) }))),
    entry('channel', new Address(channel).toScVal()),
    entry('domain', xdr.ScVal.scvSymbol(COMMITMENT_DOMAIN)),
    entry('network', xdr.ScVal.scvBytes(hash(Buffer.from(NETWORK_PASSPHRASE[network])))),
  ])
  return new Uint8Array(map.toXDR())
}

export function signCommitment(key: Keypair, channel: string, amount: bigint, network: NetworkId): string {
  return Buffer.from(key.sign(Buffer.from(commitmentBytes(channel, amount, network)))).toString('hex')
}

export function verifyCommitment(
  publicKey: string,
  bytes: Uint8Array,
  signatureHex: string,
): boolean {
  try {
    return Keypair.fromPublicKey(publicKey).verify(Buffer.from(bytes), Buffer.from(signatureHex, 'hex'))
  } catch {
    return false
  }
}
