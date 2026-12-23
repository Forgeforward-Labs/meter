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

It binds the channel, network and amount, so a commitment cannot be replayed elsewhere. Both sides compute it locally (`packages/protocol/src/commitment.ts`); in stellar mode the gateway also simulates `prepare_commitment` and rejects any difference.

## Flow

1. **Open.** Client reads `GET /.well-known/meter`, deploys a channel with `D` and its commitment key, then `POST /v1/sessions {channel, commitmentKey}`. The gateway checks recipient, token, deposit and status on-chain.
2. **Request.** `POST /v1/chat/completions` with `X-Meter-Session`. Prompt cost is added to `U`; if `U - S > W` the gateway answers 402 with `required`, the client signs it and retries once.
3. **Stream.** OpenAI-format `data:` chunks. After every `K` output tokens the gateway sends `event: meter` with `{u, s, tokens, final}`. The client checks the claim against its own count (tolerance: 2% or 8 tokens) and signs `u` in the background via `POST /v1/sessions/:id/commitments`. The SDK strips meter events before the OpenAI SDK sees them.
4. **Window.** If the next delta would make `U - S > W`, the gateway emits a meter event and pauses up to `PAUSE_TIMEOUT_MS`; with no commitment it ends with `finish_reason: "payment_required"`.
5. **Close.** `POST /v1/sessions/:id/close` or 15 minutes idle: one `close(S, sig)` transaction pays `S` and refunds `D - S`.

## Guarantees and their tests

| Guarantee | Test |
|---|---|
| `U - S <= W`, `U <= D` for any token/payment interleaving | `packages/protocol/test/window.test.ts` (fast-check) |
| Client that stops signing gets at most `W` | `apps/gateway/test/session.test.ts` › credit window |
| Over-reporting gateway gets no signature, session closed | › adversarial |
| Forged / replayed / lower / over-deposit commitments rejected | › adversarial |
| Restart keeps the last verified `S` | › durability |
| Exactly 2 chain transactions per session | › full metered session |
