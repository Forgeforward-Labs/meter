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
 *
 * Simulating on every commitment would put one RPC call per meter interval per
 * session on the public testnet RPC. For a channel running the configured contract
 * wasm, the bytes are fixed by that code, so once one simulation has matched the
 * local encoding, later commitments use the local bytes. Any other contract is
 * simulated every time.
 */
export class StellarChannelAdapter implements ChannelAdapter {
  readonly mode = 'stellar' as const
  private readonly server: rpc.Server
  private readonly rpcUrl: string
  /** channel → whether it runs the configured wasm (looked up once) */
  private readonly knownContract = new Map<string, Promise<boolean>>()
  /** channels whose simulated commitment bytes matched the local encoding */
  private readonly matched = new Set<string>()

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
    const expected = localBytes(channel, amount, this.opts.network)
    if (this.matched.has(channel)) return expected
    const bytes = await this.simulateCommitment(channel, amount)
    if (Buffer.compare(Buffer.from(bytes), Buffer.from(expected)) !== 0) {
      throw new Error('prepare_commitment bytes differ from the expected commitment format')
    }
    if (await this.runsConfiguredWasm(channel)) this.matched.add(channel)
    return bytes
  }

  /** Whether the channel's contract instance runs CHANNEL_WASM_HASH. False when no hash is configured or the lookup fails. */
  private runsConfiguredWasm(channel: string): Promise<boolean> {
    const want = this.opts.wasmHash?.toLowerCase()
    if (!want) return Promise.resolve(false)
    let p = this.knownContract.get(channel)
    if (!p) {
      p = this.instanceWasmHash(channel).then((h) => h === want, () => false)
      this.knownContract.set(channel, p)
      void p.then((ok) => { if (!ok) this.knownContract.delete(channel) })
    }
    return p
  }

  protected async instanceWasmHash(channel: string): Promise<string | null> {
    const key = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(channel).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent(),
      }),
    )
    const res = await this.server.getLedgerEntries(key)
    const exe = res.entries[0]?.val.contractData().val().instance().executable()
    if (!exe || exe.switch().value !== xdr.ContractExecutableType.contractExecutableWasm().value) return null
    return Buffer.from(exe.wasmHash()).toString('hex')
  }

  /** prepare_commitment, simulated (read-only, no fee). */
  protected async simulateCommitment(channel: string, amount: bigint): Promise<Uint8Array> {
    const call = new Contract(channel).call('prepare_commitment', nativeToScVal(amount, { type: 'i128' }))
    const tx = new TransactionBuilder(new Account(ALL_ZEROS, '0'), { fee: '100', networkPassphrase: NETWORK_PASSPHRASE[this.opts.network] })
      .addOperation(call)
      .setTimeout(30)
      .build()
    const sim = await this.server.simulateTransaction(tx)
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error('prepare_commitment simulation failed')
    return new Uint8Array(sim.result.retval.bytes())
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
