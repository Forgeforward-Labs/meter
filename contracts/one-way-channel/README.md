# one-way-channel

Meter deploys the existing [stellar-experimental/one-way-channel](https://github.com/stellar-experimental/one-way-channel) contract unchanged. **It is experimental and unaudited.**

| | |
|---|---|
| Source commit | `25dea1b303495a7a4184af7605bbb7671ff08da6` |
| Build | `cargo build --release --target wasm32v1-none -p channel` (rustc 1.93.1, soroban-sdk 25.3.0) |
| `channel.wasm` sha256 = on-chain wasm hash | `706e70a3024f7223d61c7206dffb9d154c024baf826e0ce1babce4ed911f7091` |

`pnpm testnet:setup` uploads this file and refuses to continue if the hash on-chain differs from its sha256.

Constructor, called by the funder in the deploy transaction (the SDK's `stellarChannelOpener`):

```
__constructor(token: Address, from: Address, commitment_key: BytesN<32>, to: Address, amount: i128, refund_waiting_period: u32)
```

The deposit moves from `from` into the channel during deploy, so opening a session is one transaction. `close(amount, sig)` pays `amount` to `to` and refunds the rest to `from`, also in one transaction. The gateway reads `commitment_key` from the contract's instance storage when a session opens.
