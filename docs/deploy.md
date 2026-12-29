# Hosting Meter

Three services: the **gateway** (Node, SQLite on a persistent disk), **Ollama** (a small model on CPU, reachable only by the gateway) and the **web app** (static, on Vercel). Everything stays on Stellar testnet.

| Service | Built from | Public | Persistent disk |
|---|---|---|---|
| gateway | `Dockerfile` (repo root) | yes, HTTPS | `/data` (the SQLite file with every signed commitment) |
| ollama | `deploy/ollama/Dockerfile` (model built into the image) | no | not needed |
| web | `apps/web/vercel.json` | yes | no |

Run **one** gateway instance. Sessions live in its SQLite file and in memory, so two replicas would each see half the sessions.

## Try it locally first

```bash
docker compose up --build      # gateway on http://localhost:8787, Ollama beside it
```

It reads `.env` for the keys (`pnpm demo` or `pnpm testnet:setup` makes them) and builds the model into the Ollama image the first time (a few minutes).

## Gateway and Ollama on Railway

1. Create a project and a `gateway` service, then deploy this folder: `railway up --service gateway` from the repo root. It builds the root `Dockerfile`; `railway.json` sets the health check to `/healthz` and one replica. `.railwayignore` keeps `.env`, databases and `node_modules` out of the upload.
2. Add a **volume** to the gateway service, mounted at `/data` (`railway volume add --service gateway --mount-path /data`). Do this before opening any channel: without it every redeploy or variable change wipes the database, and the gateway loses the signatures it needs to close open channels (their funders then have to use the refund path in the dashboard). The gateway checks this at startup: with no Railway volume over `DB_PATH` it logs `DATABASE WILL NOT SURVIVE A RESTART`, and `/healthz` and `/v1/stats` report `durableStore: false`.
3. Add an `ollama` service and deploy only its folder: `railway up deploy/ollama --path-as-root --service ollama`. Its own `railway.json` builds `deploy/ollama/Dockerfile` with a health check on `/`. Set `OLLAMA_HOST=[::]:11434` on it (Railway's private network uses IPv6) and give it no public domain.
4. Give the gateway a public domain (Settings → Networking), then set its variables (Raw Editor, so values never sit in your shell history):

| Variable | Value |
|---|---|
| `NETWORK` | `stellar:testnet` |
| `CHANNEL_MODE` | `stellar` |
| `GATEWAY_PUBLIC_KEY`, `GATEWAY_SECRET_KEY`, `CHANNEL_WASM_HASH` | from your `.env` |
| `ADMIN_TOKEN` | a new long random string, not the local one (`openssl rand -base64 32`) |
| `AUTH_SECRET` | another long random string, so dashboard sign-ins survive restarts |
| `CORS_ORIGIN` | the web app's address, e.g. `https://meter-xyz.vercel.app` (comma-separate several) |
| `OLLAMA_BASE_URL` | `http://<ollama service name>.railway.internal:11434/v1` |
| `OLLAMA_MODELS` | `qwen2.5:0.5b` |
| `OPENROUTER_API_KEY` | optional; set a spend limit on the key first |
| `CHAT_MAX_ACTIVE` | `8` is plenty for a CPU model |
| `ASSETS` | optional: `XLM,USDC` lets funders pay in either. Prices are in USDC (set `ASSET=XLM` to keep them in XLM); XLM is priced at a live quote from the Stellar exchange, the side less favourable to the funder, locked per session. The gateway adds the payee's USDC trustline at startup (0.5 XLM reserve). If quotes fail for five minutes, USDC opens are refused and XLM keeps working. |
| `ASSET` | optional: `USDC` to bill in Circle's test USDC instead of XLM. The gateway adds its payee's USDC trustline when it starts (0.5 XLM reserve). New channels must then hold USDC. Channels already open keep their XLM and still close normally, but the dashboards add base units without asking which asset they are, so switch when no channel is open, or on a new volume. |

The Dockerfile already sets `PORT=8787`, `DB_PATH=/data/meter.db` and `TRUST_PROXY=true` (Railway's proxy adds the client address to `X-Forwarded-For`).

Check it: `https://<gateway>/.well-known/meter` should list `channelMode: "stellar"` and the models.

### Fly.io or a VM instead

- **Fly:** `fly launch --no-deploy` from the repo root (it picks up the `Dockerfile`), `fly volumes create meter_data --size 1`, mount it at `/data` in `fly.toml`, keep one machine, and run Ollama as a second app reached over `<app>.internal`. Set the variables above with `fly secrets set`.
- **Any VM with Docker:** `docker compose up -d --build` behind a TLS proxy (Caddy, nginx). Set `TRUST_PROXY=true` there only if the proxy sets `X-Forwarded-For`.

## Web app on Vercel

Import the repo and set **Root Directory** to `apps/web`, keeping "Include files outside the root directory" on (the app imports `packages/sdk` and `packages/protocol` from source). Don't use the "Services" preset Vercel offers: it would also deploy the gateway as functions, which have no persistent disk. `apps/web/vercel.json` installs only the web app and the packages it uses, runs its build and serves `dist`; leave the dashboard's build overrides off. Set, for Production:

| Variable | Value |
|---|---|
| `VITE_METER_URL` | `https://<gateway domain>` |
| `VITE_METER_PAYEES` | the gateway's `GATEWAY_PUBLIC_KEY`, so the console refuses to pay anyone else |

These are build-time values: redeploy after changing them. Routes are hash-based (`#console`, `#dashboard`, `#operator`), so no rewrites are needed.

Then add the Vercel address to the gateway's `CORS_ORIGIN`.

## Before you share the link

- The gateway account needs a little XLM for close fees; it is paid back in every settlement.
- Leave the dishonest switch off; flip it from the operator dashboard during the demo.
- Chat is rate limited per IP, per session and in total (`.env.example`); the defaults suit a demo.
- Testnet only. The contract is unaudited.
