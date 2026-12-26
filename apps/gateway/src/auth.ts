/**
 * Wallet sign-in for the developer dashboard, the Stellar way (SEP-10): the gateway hands
 * out a challenge transaction, the wallet signs it (it is never submitted, so it moves
 * nothing), and a valid signature from the account's key earns a short-lived bearer token.
 *
 * The challenge is signed with a key made for this purpose at startup, never with the
 * gateway's payee key. Tokens are HMACs, so nothing is stored per sign-in; with no
 * AUTH_SECRET set they stop working when the gateway restarts.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { Keypair, StrKey, WebAuth } from '@stellar/stellar-sdk'
import { MeterError, type AuthChallenge, type AuthToken } from '@meter/protocol'

export interface WalletAuthOptions {
  networkPassphrase: string
  /** HMAC key for tokens; random per process when omitted */
  secret?: string
  /** challenge lifetime, seconds */
  challengeTtl?: number
  /** token lifetime, ms */
  tokenTtl?: number
  now?: () => number
}

export class WalletAuth {
  private readonly key = Keypair.random()
  private readonly secret: Buffer
  private readonly challengeTtl: number
  private readonly tokenTtl: number
  private readonly now: () => number
  /** signed challenges already exchanged, until they expire (no replays) */
  private readonly used = new Map<string, number>()

  constructor(private readonly o: WalletAuthOptions) {
    this.secret = o.secret ? createHash('sha256').update(o.secret).digest() : randomBytes(32)
    this.challengeTtl = o.challengeTtl ?? 300
    this.tokenTtl = o.tokenTtl ?? 60 * 60_000
    this.now = o.now ?? Date.now
  }

  challenge(account: string, domain: string): AuthChallenge {
    if (!StrKey.isValidEd25519PublicKey(account)) throw new MeterError('bad_request', 'account must be a Stellar public key (G…)')
    const transaction = WebAuth.buildChallengeTx(this.key, account, domain, this.challengeTtl, this.o.networkPassphrase, domain)
    return { transaction, networkPassphrase: this.o.networkPassphrase }
  }

  /** Check a signed challenge and issue a token for the account that signed it. */
  exchange(signedXdr: string, domain: string): AuthToken {
    let account: string
    try {
      const read = WebAuth.readChallengeTx(signedXdr, this.key.publicKey(), this.o.networkPassphrase, domain, domain)
      account = read.clientAccountID
      // The account's own key must have signed it; a funded account with other signers still needs its master key here.
      WebAuth.verifyChallengeTxSigners(signedXdr, this.key.publicKey(), this.o.networkPassphrase, [account], domain, domain)
    } catch (e) {
      throw new MeterError('unauthorized', `sign-in failed: ${(e as Error).message}`)
    }
    const now = this.now()
    for (const [h, exp] of this.used) if (exp < now) this.used.delete(h)
    const id = createHash('sha256').update(signedXdr).digest('hex')
    if (this.used.has(id)) throw new MeterError('unauthorized', 'sign-in failed: challenge already used')
    this.used.set(id, now + this.challengeTtl * 1000)

    const expiresAt = now + this.tokenTtl
    return { token: `${account}.${expiresAt}.${this.mac(`${account}.${expiresAt}`)}`, account, expiresAt }
  }

  /** The account behind an `Authorization: Bearer …` header; throws 401 otherwise. */
  account(header: string | undefined): string {
    const token = header?.match(/^Bearer\s+(\S+)$/i)?.[1]
    const [account, exp, mac] = token?.split('.') ?? []
    if (!account || !exp || !mac) throw new MeterError('unauthorized', 'sign in with your wallet first')
    const want = Buffer.from(this.mac(`${account}.${exp}`))
    const got = Buffer.from(mac)
    if (want.length !== got.length || !timingSafeEqual(want, got)) throw new MeterError('unauthorized', 'invalid token')
    if (Number(exp) < this.now()) throw new MeterError('unauthorized', 'sign-in expired')
    return account
  }

  private mac(data: string): string {
    return createHmac('sha256', this.secret).update(data).digest('base64url')
  }
}
