import { describe, expect, it } from 'vitest'
import { Account, Address, Keypair, Operation, TransactionBuilder, rpc, scValToNative, xdr, type Transaction } from '@stellar/stellar-sdk'
import { NETWORK_PASSPHRASE, type Discovery } from '@meter/protocol'
import { keypairSigner, submitOp, type TxSigner } from '../src'

const passphrase = NETWORK_PASSPHRASE['stellar:testnet']
const op = Operation.uploadContractWasm({ wasm: new Uint8Array([0, 97, 115, 109]) })

/** Just enough of rpc.Server for submitOp: records what was sent and confirms it. */
function fakeServer(account: string) {
  const sent: Transaction[] = []
  const server = {
    getAccount: async () => new Account(account, '1'),
    prepareTransaction: async (tx: Transaction) => tx,
    sendTransaction: async (tx: Transaction) => {
      sent.push(tx)
      return { status: 'PENDING', hash: tx.hash().toString('hex') }
    },
    getTransaction: async () => ({ status: rpc.Api.GetTransactionStatus.SUCCESS, returnValue: undefined }),
  }
  return { server: server as unknown as rpc.Server, sent }
}

/** A wallet as the browser sees one: XDR in, signed XDR out, key never exposed. */
function wallet(kp: Keypair, tamper = false): TxSigner & { calls: number } {
  return {
    publicKey: kp.publicKey(),
    calls: 0,
    async signTransaction(txXdr, np) {
      this.calls++
      expect(np).toBe(passphrase)
      const tx = TransactionBuilder.fromXDR(txXdr, np) as Transaction
      if (tamper) {
        const other = new TransactionBuilder(new Account(kp.publicKey(), '1'), { fee: '9999999', networkPassphrase: np })
          .addOperation(op).setTimeout(120).build()
        other.sign(kp)
        return other.toXDR()
      }
      tx.sign(kp)
      return tx.toXDR()
    },
  }
}

describe('transaction signers', () => {
  it('submits what an external wallet signed, with its valid signature', async () => {
    const kp = Keypair.random()
    const { server, sent } = fakeServer(kp.publicKey())
    const w = wallet(kp)
    await submitOp(server, w, op, 'stellar:testnet')
    expect(w.calls).toBe(1)
    expect(sent).toHaveLength(1)
    const tx = sent[0]!
    expect(tx.source).toBe(kp.publicKey())
    expect(tx.signatures).toHaveLength(1)
    expect(kp.verify(tx.hash(), tx.signatures[0]!.signature())).toBe(true)
  })

  it('refuses a signer that returns a different transaction', async () => {
    const kp = Keypair.random()
    const { server, sent } = fakeServer(kp.publicKey())
    await expect(submitOp(server, wallet(kp, true), op, 'stellar:testnet')).rejects.toThrow('different transaction')
    expect(sent).toHaveLength(0)
  })

  it('still accepts a plain Keypair', async () => {
    const kp = Keypair.random()
    const { server, sent } = fakeServer(kp.publicKey())
    await submitOp(server, kp, op, 'stellar:testnet')
    expect(kp.verify(sent[0]!.hash(), sent[0]!.signatures[0]!.signature())).toBe(true)
    expect(keypairSigner(kp).publicKey).toBe(kp.publicKey())
  })
})

describe('stellarChannelOpener with a wallet', () => {
  it('deploys from the wallet address, which funds the channel and gets the refund', async () => {
    const { stellarChannelOpener } = await import('../src')
    const kp = Keypair.random()
    const { server, sent } = fakeServer(kp.publicKey())
    const channel = Address.contract(Buffer.alloc(32, 7)).toString()
    // Route the opener's internal rpc.Server to the fake and make the deploy return a contract address.
    const proto = rpc.Server.prototype as unknown as Record<string, unknown>
    const saved = { ...Object.fromEntries(['getAccount', 'prepareTransaction', 'sendTransaction', 'getTransaction'].map((k) => [k, proto[k]])) }
    Object.assign(proto, server, { getTransaction: async () => ({ status: rpc.Api.GetTransactionStatus.SUCCESS, returnValue: new Address(channel).toScVal() }) })
    try {
      const w = wallet(kp)
      const payee = Keypair.random().publicKey()
      const commitmentKey = Keypair.random().publicKey()
      const d = { network: 'stellar:testnet', channelWasmHash: 'ab'.repeat(32) } as Discovery
      const r = await stellarChannelOpener({ funder: w, network: 'stellar:testnet' }).open({
        deposit: 10_000_000n, recipient: payee, token: Address.contract(Buffer.alloc(32, 1)).toString(), commitmentKey, discovery: d,
      })
      expect(r.channel).toBe(channel)
      expect(w.calls).toBe(1)
      const body = sent[0]!.operations[0] as Operation.InvokeHostFunction
      const args = body.func.createContractV2().constructorArgs()
      expect(scValToNative(args[1]!)).toBe(kp.publicKey()) // from = the wallet
      expect(scValToNative(args[3]!)).toBe(payee) // to = gateway payee
      expect(Buffer.from(args[2]!.bytes()).equals(Keypair.fromPublicKey(commitmentKey).rawPublicKey())).toBe(true) // commitments use a separate key
      expect(xdr.ScVal.fromXDR(args[4]!.toXDR()).switch().name).toBe('scvI128')
    } finally {
      Object.assign(proto, saved)
    }
  })
})
