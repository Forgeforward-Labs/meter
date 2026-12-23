import { Account, Address, Contract, StrKey, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from '@stellar/stellar-sdk'
import { close as mppClose, getChannelState } from '@stellar/mpp/channel/server'
import { NETWORK_PASSPHRASE, commitmentBytes as localBytes, type NetworkId } from '@meter/protocol'
import type { ChannelAdapter, ChannelInfo } from './types'

const ALL_ZEROS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'
const DEFAULT_RPC: Record<NetworkId, string> = {
  'stellar:testnet': 'https://soroban-testnet.stellar.org',
  'stellar:pubnet': 'https://soroban-rpc.mainnet.stellar.gateway.fm',
}

/**
 * Real one-way-channel contract on Stellar, through @stellar/mpp's channel server
 * helpers. prepare_commitment is simulated (read-only, no fee) and cross-checked
 * against the locally computed bytes.
 */
export class StellarChannelAdapter implements ChannelAdapter {
  readonly mode = 'stellar' as const
  private readonly server: rpc.Server
  private readonly rpcUrl: string

  constructor(
    private readonly opts: { network: NetworkId; rpcUrl?: string | undefined; gatewaySecret: string; wasmHash: string | null },
  ) {
    this.rpcUrl = opts.rpcUrl ?? DEFAULT_RPC[opts.network]
    this.server = new rpc.Server(this.rpcUrl)
  }

  get wasmHash(): string | null {
    return this.opts.wasmHash
  }

  async read(channel: string): Promise<ChannelInfo> {
    const s = await getChannelState({ channel, network: this.opts.network, rpcUrl: this.rpcUrl })
    return {
      channel,
      funder: s.from,
      recipient: s.to,
      token: s.token,
      balance: s.balance,
      commitmentKey: await this.readCommitmentKey(channel),
      refundWaitingPeriod: s.refundWaitingPeriod,
      closing: s.closeEffectiveAtLedger != null,
    }
  }

  /** commitment_key lives in the contract's instance storage under DataKey::CommitmentKey. */
  private async readCommitmentKey(channel: string): Promise<string> {
    const key = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(channel).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent(),
      }),
    )
    const res = await this.server.getLedgerEntries(key)
    const entry = res.entries[0]
    if (!entry) throw new Error('channel instance not found')
    const storage = entry.val.contractData().val().instance().storage() ?? []
    for (const e of storage) {
      const k = scValToNative(e.key()) as unknown
      if (Array.isArray(k) && k[0] === 'CommitmentKey') return StrKey.encodeEd25519PublicKey(Buffer.from(e.val().bytes()))
    }
    throw new Error('commitment key not found in channel storage')
  }

  async commitmentBytes(channel: string, amount: bigint): Promise<Uint8Array> {
    const call = new Contract(channel).call('prepare_commitment', nativeToScVal(amount, { type: 'i128' }))
    const tx = new TransactionBuilder(new Account(ALL_ZEROS, '0'), { fee: '100', networkPassphrase: NETWORK_PASSPHRASE[this.opts.network] })
      .addOperation(call)
      .setTimeout(30)
      .build()
    const sim = await this.server.simulateTransaction(tx)
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error('prepare_commitment simulation failed')
    const bytes = new Uint8Array(sim.result.retval.bytes())
    const expected = localBytes(channel, amount, this.opts.network)
    if (Buffer.compare(Buffer.from(bytes), Buffer.from(expected)) !== 0) {
      throw new Error('prepare_commitment bytes differ from the expected commitment format')
    }
    return bytes
  }

  async close(channel: string, amount: bigint, signatureHex: string): Promise<string> {
    return mppClose({
      channel,
      amount,
      signature: Buffer.from(signatureHex, 'hex'),
      feePayer: { envelopeSigner: this.opts.gatewaySecret },
      network: this.opts.network,
      rpcUrl: this.rpcUrl,
    })
  }
}
