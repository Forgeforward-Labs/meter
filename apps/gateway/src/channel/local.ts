import { randomBytes } from 'node:crypto'
import { StrKey } from '@stellar/stellar-sdk'
import { commitmentBytes, verifyCommitment, type NetworkId } from '@meter/protocol'
import type { ChannelAdapter, ChannelInfo } from './types'

interface LocalChannel extends ChannelInfo {
  commitmentKey: string
  payouts?: { recipient: bigint; funder: bigint }
}

/**
 * In-process stand-in for the one-way-channel contract, for development and tests.
 * It enforces the same rules the contract does at close (valid signature over the
 * commitment bytes, amount <= balance) so the gateway logic is exercised unchanged.
 * Nothing here touches a network.
 */
export class LocalChannelAdapter implements ChannelAdapter {
  readonly mode = 'local' as const
  readonly wasmHash = null
  private channels = new Map<string, LocalChannel>()
  /** counts "on-chain" transactions so tests can assert exactly two per session */
  txCount = 0

  constructor(private readonly network: NetworkId) {}

  create(p: { funder: string; recipient: string; token: string; deposit: bigint; commitmentKey: string }): { channel: string; txHash: string } {
    const channel = StrKey.encodeContract(randomBytes(32))
    this.channels.set(channel, { channel, funder: p.funder, recipient: p.recipient, token: p.token, balance: p.deposit, commitmentKey: p.commitmentKey, refundWaitingPeriod: null, closing: false })
    this.txCount++
    return { channel, txHash: randomBytes(32).toString('hex') }
  }

  get(channel: string): LocalChannel | undefined {
    return this.channels.get(channel)
  }

  async read(channel: string): Promise<ChannelInfo> {
    const c = this.channels.get(channel)
    if (!c) throw new Error(`channel ${channel} not found`)
    return { ...c }
  }

  async commitmentBytes(channel: string, amount: bigint): Promise<Uint8Array> {
    if (!this.channels.has(channel)) throw new Error(`channel ${channel} not found`)
    return commitmentBytes(channel, amount, this.network)
  }

  async close(channel: string, amount: bigint, signatureHex: string): Promise<string> {
    const c = this.channels.get(channel)
    if (!c) throw new Error(`channel ${channel} not found`)
    if (c.closing) throw new Error('channel already closed')
    if (amount > c.balance) throw new Error('amount exceeds balance')
    if (!verifyCommitment(c.commitmentKey, commitmentBytes(channel, amount, this.network), signatureHex)) {
      throw new Error('invalid commitment signature')
    }
    c.payouts = { recipient: amount, funder: c.balance - amount }
    c.balance = 0n
    c.closing = true
    this.txCount++
    return randomBytes(32).toString('hex')
  }
}
