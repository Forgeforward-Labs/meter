/**
 * Browser wallet connection through Stellar Wallets Kit (Freighter/Varial, xBull,
 * Albedo, Lobstr, Hana, Rabet). The kit is loaded on demand, so the landing page
 * and local mode never download it.
 *
 * The wallet signs exactly one transaction per session: the channel deploy, which
 * moves the deposit into the channel and makes this address the refund target.
 * Per-token commitments are signed by a separate key the SDK generates in the tab,
 * so streaming never needs a wallet popup.
 */
import { NETWORK_PASSPHRASE, toBaseUnits, type NetworkId } from '@meter/protocol'
import type { TxSigner } from '@meter/sdk'

/** the kit persists the connection under this key; read it without loading the kit */
const ACTIVE_ADDRESS_KEY = '@StellarWalletsKit/activeAddress'
const MODULE_KEY = '@StellarWalletsKit/selectedModuleId'

type Kit = typeof import('@creit.tech/stellar-wallets-kit/sdk').StellarWalletsKit
let kit: Promise<Kit> | null = null

function loadKit(network: NetworkId): Promise<Kit> {
  kit ??= (async () => {
    const [{ StellarWalletsKit }, { Networks }, ...mods] = await Promise.all([
      import('@creit.tech/stellar-wallets-kit/sdk'),
      import('@creit.tech/stellar-wallets-kit/types'),
      import('@creit.tech/stellar-wallets-kit/modules/varial'),
      import('@creit.tech/stellar-wallets-kit/modules/xbull'),
      import('@creit.tech/stellar-wallets-kit/modules/albedo'),
      import('@creit.tech/stellar-wallets-kit/modules/lobstr'),
      import('@creit.tech/stellar-wallets-kit/modules/hana'),
      import('@creit.tech/stellar-wallets-kit/modules/rabet'),
    ])
    const [varial, xbull, albedo, lobstr, hana, rabet] = mods
    StellarWalletsKit.init({
      modules: [new varial.VarialModule(), new xbull.xBullModule(), new albedo.AlbedoModule(), new lobstr.LobstrModule(), new hana.HanaModule(), new rabet.RabetModule()],
      network: network === 'stellar:pubnet' ? Networks.PUBLIC : Networks.TESTNET,
      theme: METER_THEME,
      authModal: { showInstallLabel: true, hideUnsupportedWallets: false },
    })
    return StellarWalletsKit
  })().catch((e: unknown) => {
    kit = null
    throw e
  })
  return kit
}

export interface ConnectedWallet {
  address: string
  /** kit module id, e.g. "freighter", "xbull" */
  walletId: string
}

/** The wallet remembered from an earlier visit, if any. Does not load the kit. */
export function rememberedWallet(): ConnectedWallet | null {
  try {
    const address = localStorage.getItem(ACTIVE_ADDRESS_KEY)
    const walletId = localStorage.getItem(MODULE_KEY)
    return address && walletId ? { address, walletId } : null
  } catch {
    return null
  }
}

/** Open the kit's wallet picker and return the address the user approved. */
export async function connectWallet(network: NetworkId): Promise<ConnectedWallet> {
  const k = await loadKit(network)
  const { address } = await k.authModal()
  return { address, walletId: k.selectedModule.productId }
}

export async function disconnectWallet(): Promise<void> {
  if (kit) await (await kit).disconnect()
  try {
    localStorage.removeItem(ACTIVE_ADDRESS_KEY)
    localStorage.removeItem(MODULE_KEY)
  } catch { /* storage unavailable */ }
}

/**
 * Refuse to deploy when the wallet is on another network than the gateway.
 * Some wallets (Albedo) cannot report a network; those are trusted to use the
 * passphrase passed with the transaction.
 */
export async function assertWalletNetwork(network: NetworkId): Promise<void> {
  const k = await loadKit(network)
  let reported: string | undefined
  try {
    reported = (await k.getNetwork()).networkPassphrase
  } catch {
    return
  }
  if (reported && reported !== NETWORK_PASSPHRASE[network]) {
    throw new Error(`your wallet is on another network; switch it to ${network === 'stellar:pubnet' ? 'Mainnet' : 'Testnet'}`)
  }
}

/** A TxSigner backed by the connected wallet: every signature is a wallet popup. */
export function walletSigner(address: string, network: NetworkId): TxSigner {
  return {
    publicKey: address,
    async signTransaction(txXdr, networkPassphrase) {
      const k = await loadKit(network)
      try {
        const { signedTxXdr } = await k.signTransaction(txXdr, { networkPassphrase, address })
        return signedTxXdr
      } catch (e) {
        throw new Error(walletError(e))
      }
    },
  }
}

/** The kit rejects with `{ code, message }` objects, not Errors. */
export function walletError(e: unknown): string {
  const msg = (e as { message?: string })?.message ?? String(e)
  return /reject|declin|denied|cancel/i.test(msg) ? 'signature request was rejected in the wallet' : msg
}

/** Native XLM balance in base units, or null when the account does not exist yet. */
export async function xlmBalance(address: string, network: NetworkId): Promise<bigint | null> {
  const horizon = network === 'stellar:pubnet' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org'
  const res = await fetch(`${horizon}/accounts/${address}`)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`balance lookup failed: ${res.status}`)
  const body = (await res.json()) as { balances: { asset_type: string; balance: string }[] }
  return toBaseUnits(body.balances.find((b) => b.asset_type === 'native')?.balance ?? '0')
}

/** The kit's picker, in Meter's palette. */
const METER_THEME = {
  background: '#0e1015',
  'background-secondary': '#15181f',
  'foreground-strong': '#ffffff',
  foreground: '#ece9e1',
  'foreground-secondary': '#8d9098',
  primary: '#ffd23f',
  'primary-foreground': '#0b0b0d',
  transparent: 'rgba(0, 0, 0, 0)',
  lighter: '#1f232c',
  light: '#15181f',
  'light-gray': '#8d9098',
  gray: '#5c606a',
  danger: '#ff7a6b',
  border: '#1f232c',
  shadow: '0 20px 40px -12px rgba(0, 0, 0, 0.6)',
  'border-radius': '14px',
  'font-family': "'Manrope Variable', sans-serif",
}
