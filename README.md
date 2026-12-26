# Meter — pay-per-token inference on Stellar

Meter is an OpenAI-compatible LLM gateway that charges per token over Stellar MPP one-way payment channels. An agent deposits once, pays for exactly the tokens it receives with off-chain signed commitments, and settles with one transaction when the session closes. Neither side can lose more than one credit window.

```ts
const meter = new MeterClient({ gatewayUrl, opener, guard: { budget, maxPriceOut1k, payees } })
await meter.openSession({ deposit: 10_000_000n })                        // 1 XLM
const ai = new OpenAI({ baseURL: meter.baseURL, apiKey: 'x', fetch: meter.fetch })        // the 2-line change
```

## Status

| Part | State |
|---|---|
| Protocol: bigint pricing, window rules, commitment bytes (match `@stellar/mpp`) | done, tested |
| Gateway: OpenAI-compatible SSE + JSON, sessions, metering, credit window, 402, commitments, close, idle close, SQLite | done, tested |
| SDK: `fetch` wrapper for the OpenAI SDK, token-count check, guard, 402 retry, close | done, tested |
| Model backends: mock, Ollama, OpenRouter, any OpenAI-compatible upstream; several models at once, each with its own price | done, tested |
| Console: agent presets, model picker, reply language | done |
| Channel: local fake chain (dev/tests) | done |
| Channel: Stellar testnet deploy, verify, close | done, verified on testnet (`pnpm e2e:testnet`) |
| Web console on the SDK: chat, live meter, channel panel, stop-paying toggle, explorer links | done; tested in local mode and on testnet from the browser |
| Browser wallets (Freighter/Varial, xBull, Albedo, LOBSTR, Hana, Rabet) fund the channel and get the refund | done; verified on testnet with a real browser wallet |
| `pnpm demo` one-command testnet demo | done |
| Headless agent (`pnpm demo:agent`) on local or Stellar channels | done, verified on testnet |

## Try it in one command (testnet)

```bash
pnpm install
pnpm demo            # http://localhost:5173/#console
```

`pnpm demo` creates a gateway and an agent account on testnet (kept in the git-ignored `.env`), funds new ones with Friendbot, installs the pinned channel wasm if the network doesn't have it yet, then starts the gateway (real Stellar channels, mock model) and the web console. Ctrl-C stops both. Re-running reuses the accounts and skips the wasm upload.

In the console, open a channel: with **Connect wallet** your own wallet signs the deploy once and receives the refund on close (an account new to testnet is created with Friendbot); without one, the browser funds a throwaway wallet. Either way it deploys the channel, streams metered answers and settles with one close transaction, with explorer links for each. For the headless version, run `pnpm demo:agent` in a second terminal: it deploys a channel from the agent account, makes 3 paid completions and closes. Use `pnpm demo --upstream` to keep the model backend from `.env` (for example Ollama), and `PORT` / `WEB_PORT` to change the ports.

## Verify it yourself (testnet)

```bash
pnpm testnet:setup   # Friendbot-funds a gateway and an agent account, installs the pinned wasm, writes .env
pnpm e2e:testnet     # deploy a channel with 2 XLM, 3 metered completions, close, check balances on-chain
```

A run from Dec 23, 2026 (3 completions, 4395 base units consumed and paid, 1.9995605 XLM refunded):

| | |
|---|---|
| Channel wasm | `706e70a3024f7223d61c7206dffb9d154c024baf826e0ce1babce4ed911f7091` |
| Channel contract | [CCTPQVUM…UMFD](https://stellar.expert/explorer/testnet/contract/CCTPQVUMSC7K437FQJMQD2LQPZ77A5ZLIKL5X2ZSFZ6T7GYNZ3J3UMFD) |
| Deploy with deposit | [d95ed3d6…](https://stellar.expert/explorer/testnet/tx/d95ed3d63a69b675fea3dbcb5bdd9e9a25bc401c2c0afa0466c6a1bf7e8dafd2) |
| Close and refund | [ae62795c…](https://stellar.expert/explorer/testnet/tx/ae62795c07ba285369229e849e10073a0f74de05d29973483be885178ab92496) |

## Run it locally

```bash
pnpm install
pnpm test          # protocol, SDK and gateway integration tests
pnpm gateway       # http://localhost:8787, mock model, local channels
pnpm demo:agent    # 3 paid completions, close, prints hashes and totals (local or Stellar, from discovery)
pnpm dev           # gateway + web console at http://localhost:5173/#console
```

The console reads the gateway's `/.well-known/meter`. Against a local gateway it uses the fake chain. Against a `CHANNEL_MODE=stellar` gateway, the deposit comes from a connected browser wallet or, without one, a throwaway testnet wallet funded by Friendbot, so no secret key is ever configured in the web app. The wallet signs one transaction, the channel deploy, which also makes its address the refund target. Per-token commitments are signed by a separate key generated in the tab (the contract takes a commitment key apart from the funder), so streaming never triggers a wallet popup and the wallet key never signs anything else. The wallet kit is loaded only when you click Connect wallet. Point it at another gateway with `VITE_METER_URL`. The landing page reads `GET /v1/stats` (session, token and transaction totals plus the latest session, with no keys or addresses), so its live-session card and transaction comparison show this gateway's real numbers, and fall back to a labelled example when the gateway is unreachable or has metered nothing yet. To make the credit window easy to hit in a demo, start the gateway with `WINDOW_TOKENS=40 METER_INTERVAL=8`.

Configuration is in `.env.example`.

### Point the SDK at your own gateway

`gatewayUrl` can be any Meter gateway, including one you run yourself. The SDK normalizes it, so these all mean the same gateway:

```ts
new MeterClient({ gatewayUrl: 'https://meter.example.com', opener, guard })
new MeterClient({ gatewayUrl: 'https://meter.example.com/v1/', opener, guard })   // the OpenAI-style base URL works too
new MeterClient({ gatewayUrl: 'https://example.com/meter', opener, guard })        // behind a reverse proxy, under a path prefix
```

Use `meter.baseURL` (the gateway plus `/v1`) as the OpenAI SDK's `baseURL`. The address must be an absolute `http` or `https` URL with no query string; anything else throws a `TypeError` when the client is created. Only chat completions sent to that gateway are metered and paid for: requests that `meter.fetch` sends anywhere else go out unchanged, without the session header and without signing anything. Keep `guard.payees` set to your gateway's payee account (from its `/.well-known/meter`), so the client refuses to pay a gateway it doesn't expect. The headless agent reads the address from `METER_URL` (`METER_URL=https://meter.example.com pnpm demo:agent`), and the web console from `VITE_METER_URL`.

### Real models: Ollama, OpenRouter and Claude (optional)

The default model is a deterministic mock, so the demo needs no API key. The gateway can serve several real models at once, each routed to its own backend and priced on its own:

```bash
brew install ollama && ollama serve        # in its own terminal
ollama pull qwen2.5:0.5b                   # about 400 MB
```

With Ollama running, the gateway offers every chat model it has installed, as `ollama/<name>`. For the rest, in `.env`:

```bash
OLLAMA_MODELS=qwen2.5:0.5b                 # optional; pin the Ollama models instead of using all installed ones
OPENROUTER_API_KEY=sk-or-...               # optional; adds three free models (liquid/lfm-3-1.7b, nvidia/nemotron-3.5-lightning, openrouter/free)
OPENROUTER_MODELS=                         # optional; pick other OpenRouter models
ANTHROPIC_API_KEY=sk-ant-...               # optional; adds claude/claude-opus-5-6 through the Anthropic SDK
CLAUDE_MODELS=                             # optional; pick other Claude models
```

For Claude on your own machine you can skip the key: run `ant auth login` (ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart), then set only `CLAUDE_MODELS=claude-opus-5-6`. Claude replies run at low effort, with server-side refusal fallbacks on, and are priced ten times the free providers. Whenever a real provider is on, a `demo/meter-mock` model with canned answers is offered too.

`MODELS` (JSON) sets ids, prices and backends by hand. The credit window is sized by the most expensive model, and each request is charged at its own model's price. Billing always uses Meter's own token count, never the upstream's usage numbers.

In the console, pick an **agent** (Assistant, Coder, Tutor, Stellar guide: each a system prompt and a preferred model), a **provider** (Ollama, OpenRouter, Claude or Demo; ones that are off are listed with how to turn them on), a **model** from that provider, and the **reply language**. The language is stated as a rule in the system prompt, which keeps small models such as qwen2.5:0.5b from drifting into Chinese. The system prompt is sent with every request, so it is metered as prompt tokens like the rest.

## What is mocked or unfinished

- Uses `@stellar/stellar-sdk` 16.4.x: 15.x cannot decode current testnet ledgers, and 17.x rewrote the XDR API that `@stellar/mpp` 0.7.1 depends on (the peer-dependency warning is expected).
- `CHANNEL_MODE=local` simulates the channel contract in-process. It enforces the same close rules but nothing goes on-chain.
- The one-way-channel contract is experimental and unaudited; the Stellar channel spec is a draft. Testnet only.
- Non-streaming requests stop at the credit window, because the client cannot sign mid-response.

See [docs/protocol.md](docs/protocol.md) for the protocol and which test proves each guarantee.
