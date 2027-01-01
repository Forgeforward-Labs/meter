# Meter — pay-per-token inference on Stellar

Meter is an OpenAI-compatible LLM gateway that charges per token over Stellar MPP one-way payment channels. An agent deposits once, pays for exactly the tokens it receives with off-chain signed commitments, and settles with one transaction when the session closes. Neither side can lose more than one credit window.

```ts
const meter = new MeterClient({ gatewayUrl, opener, guard: { budget, maxPriceOut1k, payees } })
await meter.openSession({ deposit: 10_000_000n })                        // 1 XLM
const ai = new OpenAI({ baseURL: meter.baseURL, apiKey: 'x', fetch: meter.fetch })        // the 2-line change
```

## What's built

### Payment protocol (`packages/protocol`)
- **Exact money math:** all amounts are whole-number base units, never floats. Cost is the token count times the price per 1k, rounded up.
- **Commitments:** each one is the running total the agent has agreed to pay, signed by the agent. The byte format matches `@stellar/mpp`, so it lines up with the on-chain contract.
- **Credit window:** the gateway serves at most a fixed amount of unpaid usage before it needs a new commitment.
- **Signed receipts:** the receipt format, its signing bytes, and `auditReceipt`, the checks anyone can run on one.
- **Shared types and errors** used by every other package.

### Gateway (`apps/gateway`)
- **Drop-in for the OpenAI API:** existing OpenAI client code works against it, for streamed (SSE) and plain JSON replies.
- **Live metering:** tokens are counted as they stream. When the agent runs out of credit the gateway pauses and asks for a new commitment (HTTP 402), and it stops if the agent's count and its own disagree.
- **Persisted before acknowledged:** every commitment is stored in SQLite before the gateway confirms it, so a gateway that crashes mid-answer comes back with the session open at the last signed amount (`pnpm demo:crash` shows it on testnet).
- **Closing:** a channel settles for the highest signed amount and the rest is refunded to the funder. Idle channels close on their own. The SDK signs a commitment for 0 when it opens, so a channel that is opened and closed without a request still settles on-chain with the whole deposit refunded.
- **Two kinds of channel:** a simulated chain for development and tests, or the Stellar testnet (the contract is deployed, checked and closed on chain).
- **XLM or USDC:** `ASSET=USDC` bills in Circle's USDC instead of XLM (or `ASSET=CODE:ISSUER` for another classic asset). The channel holds the asset through its Stellar Asset Contract, prices keep their base units (5,000 per 1k tokens = 0.0005 USDC), and the gateway adds its payee's trustline at startup. Discovery says which asset it is, and the console, dashboards and landing page label every amount with it. On testnet, a funder without USDC gets it in one transaction before the deploy: a trustline plus a path payment that buys the deposit with its own XLM on the testnet exchange, so the throwaway demo wallet needs no faucet.
- **Pay in either:** `ASSETS=XLM,USDC` lets each funder choose. Prices are set in USDC by default, so bills are in dollars, and XLM is priced at a live quote from the Stellar exchange (`ASSET=XLM` flips it: prices in XLM, USDC converted; a single asset is never converted). The quote is taken both ways, selling 10 XLM for USDC and 10 USDC for XLM (Horizon strict-send paths, refreshed every minute), and the side less favourable to the funder is used. So the gateway is never paid less than its price by either measure, and a lopsided book cannot make XLM look cheap: on testnet, selling XLM "gets" 1.43 USDC each from junk offers, while buying it costs 0.11. Discovery lists each asset with its converted prices, window and minimum deposit, rounded up to whole base units. A session's prices are locked when its channel registers and returned with the open, so the SDK checks every meter event against the prices of that session, and a rate that moves later changes nothing for it. A quote older than five minutes, or no offers at all, takes that asset off the list and new channels in it are refused (503) until a fresh quote arrives. The console has a Pay in XLM / Pay in USDC switch that shows the rate and its age; the operator and developer dashboards show one asset at a time, since amounts in different assets are never added together.
- **Models:** a built-in mock, Ollama, OpenRouter and any other OpenAI-compatible upstream. Several models are served at once, each with its own price.
- **Developer sign-in:** a wallet signs a [SEP-10](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0010.md) challenge (signed, never submitted, so nothing moves) and gets a token valid for an hour. A wallet only sees its own channels.
- **Operator API:** off unless `ADMIN_TOKEN` is set. It reports revenue and sessions, closes one channel or all idle ones, and pauses models or changes prices. Price changes are stored and reach new sessions only.
- **Dishonest-gateway demo:** a switch (`DISHONEST_OVERREPORT_PCT` or the operator dashboard, refused on pubnet) makes the gateway over-report and bill inflated token counts, to show the SDK refusing to pay. See [Dishonest gateway](docs/protocol.md#dishonest-gateway).
- **Rate limits:** session opens and chat requests per client IP, chat requests per session, and requests in flight per session and across the gateway, which caps what an upstream model can bill. Over a limit the gateway answers 429 with `Retry-After`. Set `TRUST_PROXY=true` behind a reverse proxy, so the limits key on the address the proxy saw rather than an `X-Forwarded-For` the caller wrote. Settings are in `.env.example`.
- **Signed receipts:** every answer gets a receipt signed with the payee key, the key of the Stellar account the gateway announces and its channels pay out to, so no new key is needed to trust it. It states the model, prices, prompt and completion tokens, the cost, the session's running total after it, and sha256 hashes of the prompt and the answer. It names the conversation only by those hashes, so it can be shared without it. The receipt is stored with the request before the final meter event carries it to the client. `GET /v1/receipts/:id` and `GET /v1/sessions/:id/receipts` return them later. A receipt shows what the gateway charged, and the gateway cannot deny it later. Whether the charge was fair is what a recount of the text shows, and a dishonest gateway's receipt is evidence against it.
- **Discovery:** `/.well-known/meter` lists the payee, network, asset, models and prices.

### SDK (`packages/sdk`)
- **One wrapper for the OpenAI SDK:** `MeterClient` wraps its `fetch` and handles signing, the 402 retry and closing.
- **Guard:** a budget cap, a maximum price per token, and the payees the agent agrees to pay.
- **Token-count check:** the agent counts tokens itself and signs only claims within 2% or 8 tokens of its own count. Past that it raises `OverReportError` with both counts, refuses to sign and closes the channel with the last honest commitment.
- **Receipt checks:** on each final meter event the SDK checks the receipt: the signature, that the signer is the gateway's payee, the hashes of what it sent and received, the token counts and the arithmetic. `onReceipt` gets each receipt with the text it covers and the results.
- **Any gateway:** `gatewayUrl` can point at a self-hosted gateway, including one behind a path prefix. Only that gateway's completions are metered; other requests pass through untouched.

### Contract (`contracts/one-way-channel`)
- The Stellar one-way payment channel contract, deployed and closed on testnet.

### Web app (`apps/web`)
- **Landing page** with the gateway's live numbers.
- **Guided tour (`#tour`, the landing page's "Try it in 60 seconds"):** a strip above the console walks through every guarantee, one button per step: open a 2 XLM channel, ask a question, read its bill, stop paying mid-answer (a long question with signing switched off as it streams, so the gateway pauses at the credit window), pay again (the answer resumes; wait past `PAUSE_TIMEOUT_MS` and it ends with `payment_required` instead), and close with one transaction. Doing a step by hand counts too. It ends with what was paid, refunded and how many transactions it took; **guided tour** in the console header starts it again.
- **Console (`#console`):** chat with a live cost meter, a channel panel, a stop-paying switch, explorer links, and Markdown answers with highlighted code. Also:
  - agent presets, a model picker grouped by provider, and a reply-language choice;
  - a gateway picker to switch to another gateway, locked while a channel is open;
  - an **Audit** panel with your token count next to the gateway's, and a banner with the refund and close transaction when the client catches an over-report;
  - a **Bill** under every answer: prompt and completion tokens times the model's price, each rounded up to a whole base unit, the total, how much the gateway's running total actually rose, and whether your client counted the same tokens. It ends with the gateway's signed receipt for that answer, with links to verify it or download it;
  - browser wallets (Freighter, xBull, Albedo, LOBSTR, Hana, Rabet) fund the channel and receive the refund.
- **Verify page (`#verify`):** checks a receipt from the console, a saved file or a request id. Everything runs in the browser. It checks the signature, that the signer is the gateway's payee, the answer and prompt hashes, a recount of the tokens and the arithmetic. It then checks the session: every receipt is signed, their costs add up to each running total in turn, and the close paid what they add up to. Changing one number in a receipt fails the signature.
- **Developer dashboard (`#dashboard`):** wallet sign-in, balance with a testnet Friendbot button, spend per day and per model, channels with Close, and a CSV export.
- **Operator dashboard (`#operator`):** opened with the admin token. XLM settled and still owed, the payee balance, earnings per day and per model, every session with Close and Close idle, models that can be paused or repriced, and the dishonest-demo switch.

### Scripts and examples
- **`pnpm demo`:** one command that sets up testnet keys, funds accounts, creates the admin token, and starts the gateway and web app.
- **`pnpm demo:agent`:** a headless agent (`examples/agent.ts`) on local or Stellar channels.
- **`pnpm testnet:setup` and `pnpm e2e:testnet`:** a real deploy and close on testnet.
- **`pnpm demo:crash`:** kills a real gateway process mid-answer on testnet, restarts it, and shows the session carrying on and the close settling exactly what the agent signed.

### How far each part is verified
- **Tests:** protocol, SDK and gateway suites (`pnpm test`), with typecheck and lint.
- **On testnet:** the end-to-end run (`pnpm e2e:testnet`, including the unused-channel refund and the dishonest gateway), a USDC channel (`pnpm e2e:usdc`), the crash-recovery run (`pnpm demo:crash`), the headless agent, funding and refunds from a real browser wallet, the developer sign-in endpoints, and the operator API's "off" response.
- **Against a local gateway only:** both dashboards. Neither has been tried with a wallet extension signing in or with real testnet channels.

Known limits are listed under [What is mocked or unfinished](#what-is-mocked-or-unfinished).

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
pnpm e2e:testnet     # deploy a channel with 2 XLM, 3 metered completions, close, check balances on-chain; then open and close an unused channel and check the full refund, then run a channel against the gateway in dishonest mode and check only the honest amount settles
pnpm e2e:usdc        # a gateway set up like the hosted one (XLM and USDC, priced in USDC), with throwaway accounts: a funder buys 2 USDC with Friendbot XLM, 2 metered completions, close, USDC balances checked on-chain; then a second funder pays in XLM at the live rate; every signed receipt checked
pnpm demo:crash      # kill the gateway with SIGKILL mid-answer, restart it on the same database, carry on, close and check the payout
```

`pnpm demo:crash` runs the gateway as its own process with a fresh database. It streams a long answer, kills the gateway once a few commitments are acknowledged, then shows what was on disk (the last signed `S` and its signature), restarts the gateway, asks one more question on the same channel and closes. The gateway can lose at most the tokens it sent past the last signature (never more than one credit window); the agent pays only what it signed. A run from Dec 26, 2026: killed at S = 1990 with 2150 delivered, resumed at S = 1990, closed for 3125 base units with 1.9996875 XLM refunded ([close](https://stellar.expert/explorer/testnet/tx/d57af480860d2aa2a785815772f894ff5c6a8a7d03266328e3b6fa2ab0c87d4c)).

A run from Jan 1, 2027 (3 completions, 4395 base units consumed and paid, 1.9995605 XLM refunded; 10/10 checks passed):

| | |
|---|---|
| Channel wasm | `706e70a3024f7223d61c7206dffb9d154c024baf826e0ce1babce4ed911f7091` |
| Channel contract | [CBSRMRIK…CQQE](https://stellar.expert/explorer/testnet/contract/CBSRMRIK2YEWNZYP36RAKO6FDKWCHGBJIDHEYJFT7TLXBAXODRWNCQQE) |
| Deploy with deposit | [8bac7790…](https://stellar.expert/explorer/testnet/tx/8bac7790587b9f09ead74439415ad2b0c95278d6d8241b8a11c4a50cfcb3294c) |
| Close and refund | [e6bafef8…](https://stellar.expert/explorer/testnet/tx/e6bafef83732d9671be1a36a1d62106b2473cc4d9ad116713bf6097cf1457876) |
| Unused channel, closed with the whole deposit refunded | [d7aafe46…](https://stellar.expert/explorer/testnet/tx/d7aafe463790999f172bf91e24ce1f4491d777cb26fd3c11e372e6cf04eafa02) |
| Dishonest gateway (claimed 80 tokens, client counted 64): settles only what was signed | [5325165d…](https://stellar.expert/explorer/testnet/tx/5325165d65d431f9bd678f12307950cff87cb02c86eb6f82c9060bd9733da8ab) |
| Funder recovers a channel the gateway never closes | [8a72c32f…](https://stellar.expert/explorer/testnet/tx/8a72c32fc8d5fb52a61ab69a49a8cd5eaca4d857430fb9bb7a08a095ab2ad962) start · [8f46ad21…](https://stellar.expert/explorer/testnet/tx/8f46ad2179227cb8bb8053435f552dda0463f1c6d23ddf698628241e9e7310e2) refund |

## Host it

The gateway and Ollama ship as Docker images (`Dockerfile`, `deploy/ollama/Dockerfile`, `docker-compose.yml` to try them together) and the web app deploys to Vercel with `apps/web/vercel.json`. Railway, Fly and plain-VM steps, with every variable to set, are in [docs/deploy.md](docs/deploy.md).

## Run it locally

```bash
pnpm install
pnpm test          # protocol, SDK and gateway integration tests
pnpm gateway       # http://localhost:8787, mock model, local channels
pnpm demo:agent    # 3 paid completions, close, prints hashes and totals (local or Stellar, from discovery)
pnpm dev           # gateway + web console at http://localhost:5173/#console
```

The console reads the gateway's `/.well-known/meter`. Against a local gateway it uses the fake chain. Against a `CHANNEL_MODE=stellar` gateway, the deposit comes from a connected browser wallet or, without one, a throwaway testnet wallet funded by Friendbot, so no secret key is ever configured in the web app. The wallet signs one transaction, the channel deploy, which also makes its address the refund target. Per-token commitments are signed by a separate key generated in the tab (the contract takes a commitment key apart from the funder), so streaming never triggers a wallet popup. Apart from that deploy, the wallet signs only the dashboard's sign-in challenge, a transaction that is never submitted. The wallet kit is loaded only when you click Connect wallet. Point it at another gateway with `VITE_METER_URL`. The landing page reads `GET /v1/stats` (session, token and transaction totals plus the latest session, with no keys or addresses), so its live-session card and transaction comparison show this gateway's real numbers, and fall back to a labelled example when the gateway is unreachable or has metered nothing yet. To make the credit window easy to hit in a demo, start the gateway with `WINDOW_TOKENS=40 METER_INTERVAL=8`.

Configuration is in `.env.example`.

### Developer dashboard

`http://localhost:5173/#dashboard` shows what one wallet has spent on the selected gateway. Connect the wallet that funds your channels and sign in: the gateway sends a [SEP-10](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0010.md) challenge, a transaction the wallet signs but nobody submits, so it moves nothing. The gateway checks the signature and returns a bearer token that lasts an hour (kept in that tab). The dashboard then shows:

- the wallet's XLM balance (with a Friendbot button on testnet) and the deposit still unspent in its open channels;
- total spend and tokens, spend per day for the last 14 days, and spend per model;
- every channel the wallet funded on this gateway, with live figures for open ones, explorer links, and **Close** to settle an open channel now: the gateway is paid what was signed and the rest goes back to the wallet;
- a CSV export of the same, with exact amounts.

The API behind it, for your own tools: `GET /v1/auth?account=G…` returns the challenge, `POST /v1/auth {transaction}` exchanges the signed challenge for `{token, account, expiresAt}`, and with `Authorization: Bearer <token>`, `GET /v1/me` returns the overview and `POST /v1/me/sessions/:id/close` settles one of the account's sessions (anyone else's looks like a missing one). Types are in `@meter/protocol` (`DeveloperOverview`). Sessions are matched by the channel's funder, so channels funded by the console's throwaway demo wallet don't show up; on a local gateway, the console records a connected wallet as the funder. Tokens are signed with `AUTH_SECRET` if set, otherwise with a random key that resets on restart.

### Operator dashboard

`http://localhost:5173/#operator` is for whoever runs the gateway. Set `ADMIN_TOKEN` (24+ characters) in the gateway's `.env` and restart it (`pnpm demo` makes one), then paste the token into the page; it stays in that tab. Without `ADMIN_TOKEN` the admin API is off and answers 403. The page shows:

- XLM settled on closed channels, XLM owed by open ones (signed, collected at close) and any consumed but not yet signed, the payee's balance on testnet, and tokens, requests, sessions and wallets served;
- earnings per day for the last 14 days and per model;
- the models with a **serving** switch and their prices. A paused model leaves discovery and refuses requests, even in open sessions. New prices reach new sessions only, because each session keeps the prices it opened with. Changes are kept in the gateway database across restarts; **Reset** goes back to the configured prices;
- the latest 100 sessions with funder, consumed, signed and unsigned amounts, **Close** to settle one now, and **Close idle** for every open channel idle longer than a chosen time.

The API behind it, all with `Authorization: Bearer <ADMIN_TOKEN>`: `GET /v1/admin/overview` (`OperatorOverview` in `@meter/protocol`), `POST /v1/admin/sessions/:id/close`, `POST /v1/admin/close-idle {idleMs}`, `POST /v1/admin/models {model, enabled?, priceIn1k?, priceOut1k?, reset?}` with prices in base units per 1k tokens, and `POST /v1/admin/dishonest {pct}` for the dishonest-gateway demo (0 = honest). Wrong tokens are rate limited. The credit window W stays what it was at startup, so raising prices far above the configured ones shrinks the window in tokens until a restart.

### Point the SDK at your own gateway

`gatewayUrl` can be any Meter gateway, including one you run yourself. The SDK normalizes it, so these all mean the same gateway:

```ts
new MeterClient({ gatewayUrl: 'https://meter.example.com', opener, guard })
new MeterClient({ gatewayUrl: 'https://meter.example.com/v1/', opener, guard })   // the OpenAI-style base URL works too
new MeterClient({ gatewayUrl: 'https://example.com/meter', opener, guard })        // behind a reverse proxy, under a path prefix
```

Use `meter.baseURL` (the gateway plus `/v1`) as the OpenAI SDK's `baseURL`. The address must be an absolute `http` or `https` URL with no query string; anything else throws a `TypeError` when the client is created. Only chat completions sent to that gateway are metered and paid for: requests that `meter.fetch` sends anywhere else go out unchanged, without the session header and without signing anything. Keep `guard.payees` set to your gateway's payee account (from its `/.well-known/meter`), so the client refuses to pay a gateway it doesn't expect. The headless agent reads the address from `METER_URL` (`METER_URL=https://meter.example.com pnpm demo:agent`). The web console starts on `VITE_METER_URL`; click the gateway badge at the top of the console to switch to another one (allowed only when no channel is open, since a channel belongs to the gateway that registered it). The choice is remembered in that browser, and **Use default** goes back. A gateway you type in is pinned to the payee it announces when the console connects, which the picker shows, and it must allow the console's origin in `CORS_ORIGIN`.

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

`MODELS` (JSON) sets ids, prices and backends by hand. The credit window is sized by the most expensive model, and each request is charged at its own model's price. Billing always uses Meter's own token count, never the upstream's usage numbers. If the upstream fails before sending anything (an OpenRouter rate limit, say), the prompt reserved for that request is released and nothing is charged; if it fails part way, the prompt and the tokens already sent are billed.

In the console, pick an **agent** (Assistant, Coder, Tutor, Stellar guide: each a system prompt and a preferred model), a **provider** (Ollama, OpenRouter, Claude or Demo; only the ones the gateway has switched on are listed), a **model** from that provider, and the **reply language**. A first visit starts on the gateway's first OpenRouter model when it has one. The language is stated as a rule in the system prompt, which keeps small models such as qwen2.5:0.5b from drifting into Chinese. For the self-hosted 0.5B model, the Assistant and Stellar guide prompts include reference answers to their starter questions and the selected model's live price; questions you type yourself get the model's own answer. The system prompt is sent with every request, so it is metered as prompt tokens like the rest.

Both assets on one gateway, Jan 1, 2027 (`pnpm e2e:usdc`: `ASSETS=XLM,USDC`, priced in USDC as hosted, demo model, throwaway accounts; every answer's signed receipt checked; 12/12 checks passed). The XLM session's prices come from the live rate, 1 USDC = 8.6008374 XLM on the testnet exchange:

| Session | Prices per 1k (prompt · completion) | Paid | Refunded | Transactions |
|---|---|---|---|---|
| USDC, 2 USDC deposit, 2 answers | 0.0005 · 0.002 USDC | 0.0003145 USDC | 1.9996855 USDC | funding [77c409d1…](https://stellar.expert/explorer/testnet/tx/77c409d191a67e2a8ee51913ad6f8326820d54ff5572d1ce59ac44bb5e4f816f) · deploy [96e68819…](https://stellar.expert/explorer/testnet/tx/96e68819fa6cdf564faffaa14294ea4f2306a332b65820d3b5f270d5c4ef3392) · close [21e28cdf…](https://stellar.expert/explorer/testnet/tx/21e28cdf0c2d82970aa380dfb78b516670c71d5a690262b8e5607e8bced0afc2) |
| XLM, 8.6008375 XLM deposit, 1 answer | 0.0043005 · 0.0172017 XLM | 0.0017289 XLM | 8.5991086 XLM | deploy [1c473734…](https://stellar.expert/explorer/testnet/tx/1c47373407adfa70a308b44a80b02168e69334ff17397beaeba52f29acc87915) · close [6360ff9f…](https://stellar.expert/explorer/testnet/tx/6360ff9f901bba7fd40e3d3a3c1f4299fbcadc67a6177ba247edc8989648b88f) |

The funding transaction is the funder's own (a USDC trustline and a path payment from XLM), not part of the session.

## What is mocked or unfinished

- Uses `@stellar/stellar-sdk` 16.4.x: 15.x cannot decode current testnet ledgers, and 17.x rewrote the XDR API that `@stellar/mpp` 0.7.1 depends on (the peer-dependency warning is expected).
- `CHANNEL_MODE=local` simulates the channel contract in-process. It enforces the same close rules but nothing goes on-chain.
- The one-way-channel contract is experimental and unaudited; the Stellar channel spec is a draft. Testnet only.
- Non-streaming requests stop at the credit window, because the client cannot sign mid-response.
- A client that doesn't send the zero commitment at open (anything not using this SDK) and spends nothing gets no close transaction, so its deposit stays in the contract until the funder reclaims it through the contract's refund path. The dashboard marks these "nothing signed", and its **Deposits to recover** panel (read from the chain, so it works when the gateway has lost the channel or is offline) starts the refund and withdraws it once the waiting period passes.

See [docs/protocol.md](docs/protocol.md) for the protocol and which test proves each guarantee.
