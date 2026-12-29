/**
 * Holding the asset a gateway bills in. XLM needs nothing. A classic asset such as USDC
 * needs a trustline before an account can hold it, and on testnet some to deposit: this
 * buys it with the account's own XLM on the testnet exchange (a path payment to itself),
 * so a Friendbot-funded wallet can open a USDC channel without a faucet.
 */
import { Account, Asset, Operation, TransactionBuilder, type Keypair } from '@stellar/stellar-sdk'
import { NETWORK_PASSPHRASE, fromBaseUnits, isNative, stellarAsset, toBaseUnits, type AssetInfo, type NetworkId } from '@meter/protocol'
import { DEFAULT_HORIZON } from './recovery'
import { asSigner, type TxSigner } from './stellar'

interface HorizonBalance {
  asset_type: string
  asset_code?: string
  asset_issuer?: string
  balance: string
}

export interface AssetHolding {
  /** the account exists on the network */
  exists: boolean
  /** it can hold the asset: always for XLM, with a trustline otherwise */
  trusted: boolean
  /** base units of the asset (0 without a trustline) */
  balance: bigint
  /** base units of XLM, for fees and reserves */
  xlm: bigint
}

/** What an account holds of `asset`, and of XLM for fees. */
export async function assetHolding(account: string, asset: AssetInfo, network: NetworkId, opts: { horizonUrl?: string } = {}): Promise<AssetHolding> {
  const res = await fetch(`${opts.horizonUrl ?? DEFAULT_HORIZON[network]}/accounts/${encodeURIComponent(account)}`)
  if (res.status === 404) return { exists: false, trusted: isNative(asset), balance: 0n, xlm: 0n }
  if (!res.ok) throw new Error(`horizon ${res.status} reading ${account}`)
  const body = (await res.json()) as { balances: HorizonBalance[] }
  const native = body.balances.find((b) => b.asset_type === 'native')
  const xlm = native ? toBaseUnits(native.balance) : 0n
  if (isNative(asset)) return { exists: true, trusted: true, balance: xlm, xlm }
  const line = body.balances.find((b) => b.asset_code === asset.code && b.asset_issuer === asset.issuer)
  return { exists: true, trusted: !!line, balance: line ? toBaseUnits(line.balance) : 0n, xlm }
}

export interface AcquireResult {
  /** the transaction hash, or null when nothing was needed */
  hash: string | null
  /** a trustline was added */
  trusted: boolean
  /** base units of the asset bought */
  bought: bigint
  /** base units of XLM it cost at most (the path payment's send max) */
  spentMax: bigint
}

/**
 * Make sure `signer` holds at least `amount` of `asset`: adds the trustline if missing and,
 * on testnet, buys the shortfall with XLM on the exchange. One transaction, one signature.
 * `amount` 0 only adds the trustline (what a gateway payee needs to be paid in the asset).
 */
export async function acquireAsset(
  signer: Keypair | TxSigner,
  asset: AssetInfo,
  amount: bigint,
  network: NetworkId,
  opts: { horizonUrl?: string; slippageBps?: number } = {},
): Promise<AcquireResult> {
  const s = asSigner(signer)
  const base = opts.horizonUrl ?? DEFAULT_HORIZON[network]
  if (isNative(asset)) return { hash: null, trusted: false, bought: 0n, spentMax: 0n }
  const have = await assetHolding(s.publicKey, asset, network, opts)
  if (!have.exists) throw new Error(`account ${s.publicKey} does not exist yet: fund it with XLM first`)
  const shortfall = amount > have.balance ? amount - have.balance : 0n
  if (have.trusted && shortfall === 0n) return { hash: null, trusted: false, bought: 0n, spentMax: 0n }
  if (shortfall > 0n && network !== 'stellar:testnet') throw new Error(`not enough ${asset.code}: need ${fromBaseUnits(shortfall)} more`)

  const target = stellarAsset(asset)
  const ops = []
  if (!have.trusted) ops.push(Operation.changeTrust({ asset: target }))
  let spentMax = 0n
  if (shortfall > 0n) {
    const q = new URLSearchParams({
      source_assets: 'native',
      destination_asset_type: asset.code.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12',
      destination_asset_code: asset.code,
      destination_asset_issuer: asset.issuer!,
      destination_amount: fromBaseUnits(shortfall),
    })
    const paths = await fetch(`${base}/paths/strict-receive?${q}`)
    if (!paths.ok) throw new Error(`horizon ${paths.status} finding a path to ${asset.code}`)
    const records = ((await paths.json()) as { _embedded?: { records?: { source_amount: string; path: { asset_type: string; asset_code?: string; asset_issuer?: string }[] }[] } })
      // oxlint-disable-next-line no-underscore-dangle
      ._embedded?.records ?? []
    const best = records.sort((a, b) => (toBaseUnits(a.source_amount) < toBaseUnits(b.source_amount) ? -1 : 1))[0]
    if (!best) throw new Error(`no ${asset.code} for sale on the testnet exchange right now; get some from faucet.circle.com`)
    const cost = toBaseUnits(best.source_amount)
    spentMax = cost + (cost * BigInt(opts.slippageBps ?? 300)) / 10_000n + 1n
    // keep 2.5 XLM for the base reserve, the trustline's reserve and fees
    if (spentMax + 25_000_000n > have.xlm) throw new Error(`not enough XLM to buy ${fromBaseUnits(shortfall)} ${asset.code}: about ${fromBaseUnits(spentMax)} XLM needed`)
    ops.push(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: fromBaseUnits(spentMax),
        destination: s.publicKey,
        destAsset: target,
        destAmount: fromBaseUnits(shortfall),
        path: best.path.map((p) => (p.asset_type === 'native' ? Asset.native() : new Asset(p.asset_code!, p.asset_issuer!))),
      }),
    )
  }

  const acct = await fetch(`${base}/accounts/${encodeURIComponent(s.publicKey)}`)
  const { sequence } = (await acct.json()) as { sequence: string }
  const passphrase = NETWORK_PASSPHRASE[network]
  const builder = new TransactionBuilder(new Account(s.publicKey, sequence), { fee: '10000', networkPassphrase: passphrase }).setTimeout(120)
  for (const op of ops) builder.addOperation(op)
  const tx = builder.build()
  const signed = TransactionBuilder.fromXDR(await s.signTransaction(tx.toXDR(), passphrase), passphrase)
  if (!signed.hash().equals(tx.hash())) throw new Error('signer returned a different transaction')
  const sent = await fetch(`${base}/transactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ tx: signed.toXDR() }),
  })
  const out = (await sent.json()) as { hash?: string; extras?: { result_codes?: unknown } }
  if (!sent.ok || !out.hash) throw new Error(`getting ${asset.code} failed: ${JSON.stringify(out.extras?.result_codes ?? sent.status)}`)
  return { hash: out.hash, trusted: !have.trusted, bought: shortfall, spentMax }
}
