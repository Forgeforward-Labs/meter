# Meter gateway. Runs the TypeScript sources with tsx; SQLite lives on a volume at /data.
FROM node:22-bookworm-slim

# better-sqlite3 usually installs a prebuilt binary; the toolchain is the fallback.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

WORKDIR /app
# Every workspace manifest, so the lockfile matches, then only the gateway and what it needs.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/gateway/package.json apps/gateway/
COPY apps/web/package.json apps/web/
COPY packages/protocol/package.json packages/protocol/
COPY packages/sdk/package.json packages/sdk/
COPY examples/package.json examples/
COPY scripts/package.json scripts/
RUN pnpm install --frozen-lockfile --filter "@meter/gateway..."

COPY packages/protocol packages/protocol
COPY packages/sdk packages/sdk
COPY apps/gateway apps/gateway

ENV NODE_ENV=production \
    PORT=8787 \
    DB_PATH=/data/meter.db \
    TRUST_PROXY=true \
    LOG_LEVEL=info
# Mount a volume at /data (Railway Volumes, or docker run -v); Railway rejects the VOLUME instruction.
RUN mkdir -p /data
EXPOSE 8787
WORKDIR /app/apps/gateway
CMD ["node", "--import", "tsx", "src/server.ts"]
