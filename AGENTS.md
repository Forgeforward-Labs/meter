# AGENTS.md

pnpm monorepo, TypeScript strict, Node 20+.

- Install: `pnpm install`
- Check everything: `pnpm typecheck && pnpm lint && pnpm test`
- Run gateway (mock model, local fake chain): `pnpm gateway` → http://localhost:8787
- One-command testnet demo (keys, wasm, gateway, web): `pnpm demo`
- Run headless agent against it: `pnpm demo:agent`
- Web demo: `pnpm web`
- Testnet: `pnpm testnet:setup` once, then `pnpm e2e:testnet` (real deploy and close), `pnpm demo:crash` (gateway killed mid-answer and restarted)

Layout: `packages/protocol` (shared types, bigint money math, commitment bytes), `packages/sdk` (MeterClient, guard, fetch wrapper), `apps/gateway` (Hono server, SQLite store, metering), `apps/web` (demo UI), `examples/`.

Rules: all money is bigint base units, never floats. Commitments must be persisted before they are acknowledged. Never log keys or signatures. Config comes from env (see `.env.example`).
