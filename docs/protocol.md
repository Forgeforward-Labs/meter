# Streaming meter protocol

Meter reuses the one-way-channel primitives from `@stellar/mpp` unchanged (contract, commitment format, verification, close) and adds pay-as-you-receive commitments sent while a response streams.

## Terms

| | |
|---|---|
| `D` | deposit locked in the channel |
| `U` | consumed: cumulative cost the gateway has metered |
| `S` | signed: highest commitment the client signed and the gateway verified |
| `W` | credit window: most the gateway delivers unpaid, `U - S <= W` |
| `K` | meter interval: output tokens between meter events |

All amounts are bigint base units (7 decimals). Cost of a request is `ceil(prompt × in1k / 1000) + ceil(completion × out1k / 1000)`, computed cumulatively so there is no per-token rounding drift. Code: `packages/protocol/src/units.ts`, `window.ts`.

## Commitment

The signed message is the XDR of the `ScVal` map that `prepare_commitment(amount)` returns:

```
{ amount: i128, channel: Address, domain: Symbol("chancmmt"), network: sha256(passphrase) }
```

It binds the channel, network and amount, so a commitment cannot be replayed elsewhere. Both sides compute it locally (`packages/protocol/src/commitment.ts`); in stellar mode the gateway also simulates `prepare_commitment` and rejects any difference. For a channel running the configured `CHANNEL_WASM_HASH`, whose bytes that code fixes, one matching simulation is enough and later commitments use the local bytes, so metering puts no load on the RPC; a channel running any other contract is simulated on every commitment.

## Flow

1. **Open.** Client reads `GET /.well-known/meter`, deploys a channel with `D` and its commitment key, then `POST /v1/sessions {channel, commitmentKey, zeroSignature}`. The gateway checks recipient, token, deposit and status on-chain. `zeroSignature` signs the commitment for 0; the gateway verifies and stores it before answering, so the channel can always be closed.
2. **Request.** `POST /v1/chat/completions` with `X-Meter-Session`. Prompt cost is added to `U`; if `U - S > W` the gateway answers 402 with `required`, the client signs it and retries once.
3. **Stream.** OpenAI-format `data:` chunks. After every `K` output tokens the gateway sends `event: meter` with `{u, s, tokens, final}`. The client checks the claim against its own count (tolerance: 2% or 8 tokens) and signs `u` in the background via `POST /v1/sessions/:id/commitments`. The SDK strips meter events before the OpenAI SDK sees them.
4. **Window.** If the next delta would make `U - S > W`, the gateway emits a meter event and pauses up to `PAUSE_TIMEOUT_MS`; with no commitment it ends with `finish_reason: "payment_required"`.
5. **Close.** `POST /v1/sessions/:id/close` or 15 minutes idle: one `close(S, sig)` transaction pays `S` and refunds `D - S`. With nothing spent, `S = 0` and the zero commitment refunds all of `D`.
6. **Funder's way out.** If the gateway never closes (it lost its database, or is gone), the funder calls `close_start`, waits the channel's refund period (17,280 ledgers, about a day, by default), then `refund` returns what the channel holds. The gateway can still close with the last signature during the wait, so neither side can take the other's money. The SDK has `findFundedChannels`, `startRefund` and `withdrawRefund`; the developer dashboard lists every such channel from the chain, gateway or not. `pnpm e2e:testnet` runs this path with a 1-ledger wait.

## Guarantees and their tests

| Guarantee | Test |
|---|---|
| `U - S <= W`, `U <= D` for any token/payment interleaving | `packages/protocol/test/window.test.ts` (fast-check) |
| Client that stops signing gets at most `W` | `apps/gateway/test/session.test.ts` › credit window |
| Over-reporting gateway gets no signature, session closed | › adversarial; `apps/gateway/test/dishonest.test.ts` |
| An unused channel settles with the whole deposit refunded | `session.test.ts` › zero commitment; `pnpm e2e:testnet` |
| Forged / replayed / lower / over-deposit commitments rejected | › adversarial |
| Restart keeps the last verified `S` | › durability; `pnpm demo:crash` (a real gateway process killed with SIGKILL mid-answer on testnet) |
| Exactly 2 chain transactions per session | › full metered session |
| Every answer has a receipt signed by the payee key; receipts add up to the session total and the close | `apps/gateway/test/receipts.test.ts` |
| A changed receipt fails its signature; a different answer fails its hash | › receipts |

## Receipts

The gateway signs a receipt for each answer with its payee key. Fields, in this order: `v`, `gateway` (the signer, the payee account), `network`, `channel`, `token`, `session`, `request`, `model`, `priceIn1k`, `priceOut1k`, `promptTokens`, `completionTokens`, `cost`, `consumedAfter`, `promptHash`, `answerHash`, `finish`, `at`.

- **Signed bytes:** the UTF-8 JSON array `["meter-receipt", v, gateway, …, at]`, with fields in the order above. This avoids depending on object key order. The signature is ed25519 by the payee key, as 64 bytes of hex.
- **`answerHash`:** sha256 of the answer text the gateway sent.
- **`promptHash`:** sha256 of `JSON.stringify(messages.map(m => [m.role, text(m.content)]))`, the same text the prompt is counted from.
- **`cost`:** `ceil(promptTokens × priceIn1k / 1000) + ceil(completionTokens × priceOut1k / 1000)`. A model that failed before answering is charged less, as little as nothing.
- **Running totals:** each receipt's `consumedAfter` is the previous one plus its `cost`. The close pays at most the last one. When the client signed every final event, it pays exactly that.

`auditReceipt` in `@meter/protocol` runs these checks, and the SDK and the verify page (`#verify`) both use it. The token recount uses the same tolerance as signing, because the gateway counts each streamed piece while a recount counts the whole text.

## Dishonest gateway

The client never takes the gateway's word for how many tokens it sent. The SDK counts every streamed token with the same tokenizer and checks each meter event before signing:

- **Within tolerance** (the claim exceeds its own count by at most 2% or 8 tokens, whichever is larger): it signs the claimed `u`. The most a gateway can skim this way is that slack.
- **Past tolerance:** it signs nothing for that event, raises `OverReportError` with both counts (`claimed`, `counted`), ends the stream and closes the channel. The close can only use the last commitment the client signed, so the gateway is paid that and the rest of `D` is refunded. The gateway is never paid for the inflated count.

To see it, the gateway has a demo switch that makes it lie: `DISHONEST_OVERREPORT_PCT` in the environment, or the **Dishonest demo** switch in the operator dashboard (`POST /v1/admin/dishonest {pct}`). New answers then report and bill completion tokens inflated by that percentage. It is refused on pubnet. The console's **Audit** panel shows the client's count next to the gateway's and, when the client refuses, the refund and the close transaction.

| What | Test |
|---|---|
| An over-report inside tolerance is signed | `apps/gateway/test/dishonest.test.ts` › inside tolerance |
| An over-report past tolerance gets no signature; close settles the last honest commitment; refund = `D - S` | › outside tolerance |
| The switch works live and is refused on pubnet | › operator switch |
| The same on Stellar testnet, checked on-chain | `pnpm e2e:testnet` › dishonest gateway |
