/**
 * The funder's own way out of a channel, with no gateway involved.
 *
 * A one-way channel normally closes when the gateway submits the client's latest
 * commitment. If the gateway never does (it lost its database, went offline, or never
 * held a signature), the funder can: `close_start` starts the channel's refund waiting
 * period, and once it has passed, `refund` returns whatever is left to the funder. During
 * the wait the gateway can still close with a signed commitment, so it is never cheated.
 */
import { Account, Address, Contract, rpc, scValToNative, xdr, TransactionBuilder, type Keypair } from '@stellar/stellar-sdk'
import { NETWORK_PASSPHRASE, type NetworkId } from '@meter/protocol'
import { DEFAULT_RPC, submitOp, withRetry, type Submitted, type TxSigner } from './stellar'

export const DEFAULT_HORIZON: Record<NetworkId, string> = {
  'stellar:testnet': 'https://horizon-testnet.stellar.org',
  'stellar:pubnet': 'https://horizon.stellar.org',
}

const ZERO_ACCOUNT = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'

/** ~5 s per ledger, for turning ledger counts into rough durations */
export const LEDGER_SECONDS = 5

export interface ChannelOnChain {
  channel: string
  /** funder: pays the deposit, receives the refund */
  from: string
  /** recipient: the gateway's payee */
  to: string
  token: string
  /** what the contract still holds, base units */
  balance: bigint
  refundWaitingPeriod: number
  /** ledger from which `refund` is allowed; null until `close_start` */
  closeEffectiveAtLedger: number | null
  currentLedger: number
  /** hex hash of the contract's wasm, to tell Meter channels from other contracts */
  wasmHash: string | null
}

export type RefundState =
  | { kind: 'empty' }
  /** nothing started: the funder may call close_start */
  | { kind: 'open' }
  /** close_start done; refund allowed after `ledgersLeft` more ledgers */
  | { kind: 'waiting'; ledgersLeft: number }
  /** the funder may call refund now */
  | { kind: 'ready' }

export function refundState(c: ChannelOnChain): RefundState {
  if (c.balance === 0n) return { kind: 'empty' }
  if (c.closeEffectiveAtLedger === null) return { kind: 'open' }
  const left = c.closeEffectiveAtLedger - c.currentLedger
  return left > 0 ? { kind: 'waiting', ledgersLeft: left } : { kind: 'ready' }
}

const isEnumKey = (k: xdr.ScVal, name: string) => {
  if (k.switch().value !== xdr.ScValType.scvVec().value) return false
  const v = k.vec()
  return !!v && v.length === 1 && v[0]!.switch().value === xdr.ScValType.scvSymbol().value && v[0]!.sym().toString() === name
}

/** Read a channel's getters (simulated, no fee) and its instance storage. */
export async function readChannel(channel: string, network: NetworkId, opts: { rpcUrl?: string } = {}): Promise<ChannelOnChain> {
  const server = new rpc.Server(opts.rpcUrl ?? DEFAULT_RPC[network])
  const passphrase = NETWORK_PASSPHRASE[network]
  const c = new Contract(channel)
  // Simulation needs a source account but never loads it: the all-zeros account will do.
  const source = new Account(ZERO_ACCOUNT, '0')
  const get = async (fn: string): Promise<xdr.ScVal> => {
    const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: passphrase }).addOperation(c.call(fn)).setTimeout(30).build()
    const sim = await withRetry(() => server.simulateTransaction(tx))
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error(`${fn} simulation failed on ${channel}`)
    return sim.result.retval
  }
  const [balance, wait, token, from, to] = await Promise.all(['balance', 'refund_waiting_period', 'token', 'from', 'to'].map(get))
  const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: Address.fromString(channel).toScAddress(),
    key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent(),
  }))
  const [entries, latest] = await Promise.all([withRetry(() => server.getLedgerEntries(key)), withRetry(() => server.getLatestLedger())])
  let closeAt: number | null = null
  let wasmHash: string | null = null
  const instance = entries.entries[0]?.val.contractData().val().instance()
  if (instance) {
    const exe = instance.executable()
    if (exe.switch().value === xdr.ContractExecutableType.contractExecutableWasm().value) wasmHash = Buffer.from(exe.wasmHash()).toString('hex')
    for (const e of instance.storage() ?? []) if (isEnumKey(e.key(), 'CloseEffectiveAtLedger')) closeAt = e.val().u32()
  }
  return {
    channel,
    from: Address.fromScVal(from!).toString(),
    to: Address.fromScVal(to!).toString(),
    token: Address.fromScVal(token!).toString(),
    balance: BigInt(scValToNative(balance!) as bigint),
    refundWaitingPeriod: wait!.u32(),
    closeEffectiveAtLedger: closeAt,
    currentLedger: latest.sequence,
    wasmHash,
  }
}

interface HorizonOp {
  type: string
  asset_balance_changes?: { type: string; from?: string; to?: string }[]
}

/**
 * Contracts this account has deposited into, newest first, from its Horizon history
 * (contract calls that moved tokens from the account to a contract). Candidates only:
 * check each with `readChannel` before acting on it.
 */
export async function findDepositedContracts(account: string, network: NetworkId, opts: { horizonUrl?: string; maxOps?: number } = {}): Promise<string[]> {
  const base = opts.horizonUrl ?? DEFAULT_HORIZON[network]
  const found = new Set<string>()
  let url: string | null = `${base}/accounts/${account}/operations?order=desc&limit=200`
  let seen = 0
  while (url && seen < (opts.maxOps ?? 1000)) {
    const res: Response = await fetch(url)
    if (res.status === 404) return []
    if (!res.ok) throw new Error(`Horizon ${res.status}`)
    const body = (await res.json()) as { _embedded: { records: HorizonOp[] }; _links: { next?: { href: string } } }
    // Horizon's HAL field names
    // oxlint-disable-next-line no-underscore-dangle
    const records = body._embedded.records
    for (const r of records) {
      if (r.type !== 'invoke_host_function') continue
      for (const ch of r.asset_balance_changes ?? []) if (ch.from === account && ch.to?.startsWith('C')) found.add(ch.to)
    }
    seen += records.length
    // oxlint-disable-next-line no-underscore-dangle
    url = records.length === 200 ? body._links.next?.href ?? null : null
  }
  return [...found]
}

/**
 * Channels this account funded that still hold a deposit. With `wasmHash`, only Meter
 * channels (that contract) are kept.
 */
export async function findFundedChannels(account: string, network: NetworkId, opts: { wasmHash?: string | null; rpcUrl?: string; horizonUrl?: string } = {}): Promise<ChannelOnChain[]> {
  const candidates = await findDepositedContracts(account, network, opts)
  const out: ChannelOnChain[] = []
  // a few at a time, to stay inside public RPC rate limits
  for (let i = 0; i < candidates.length; i += 4) {
    const batch = await Promise.all(candidates.slice(i, i + 4).map((c) => readChannel(c, network, opts).catch(() => null)))
    for (const ch of batch) {
      if (!ch || ch.from !== account || ch.balance === 0n) continue
      if (opts.wasmHash && ch.wasmHash !== opts.wasmHash.toLowerCase()) continue
      out.push(ch)
    }
  }
  return out
}

/** Funder only: start the refund waiting period (`close_start`). */
export function startRefund(channel: string, funder: Keypair | TxSigner, network: NetworkId, opts: { rpcUrl?: string } = {}): Promise<Submitted> {
  return submitOp(new rpc.Server(opts.rpcUrl ?? DEFAULT_RPC[network]), funder, new Contract(channel).call('close_start'), network)
}

/** Funder only, after the waiting period: return what the channel holds to the funder (`refund`). */
export function withdrawRefund(channel: string, funder: Keypair | TxSigner, network: NetworkId, opts: { rpcUrl?: string } = {}): Promise<Submitted> {
  return submitOp(new rpc.Server(opts.rpcUrl ?? DEFAULT_RPC[network]), funder, new Contract(channel).call('refund'), network)
}
