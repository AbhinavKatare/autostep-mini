FROM node:22-bookworm-slim AS builder

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable && \
    apt-get update && \
    apt-get install -y --no-install-recommends python3 make g++ && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/tools/package.json ./packages/tools/package.json
COPY apps/api/package.json ./apps/api/package.json

RUN pnpm install --frozen-lockfile --filter @autostep-mini/tools --filter @autostep-mini/api

COPY packages/tools ./packages/tools
COPY apps/api ./apps/api
COPY prompts ./prompts
COPY data/activity.json ./data/activity.json
COPY data/sample-events.json ./data/sample-events.json

RUN pnpm --filter @autostep-mini/tools build && \
    pnpm --filter @autostep-mini/api build && \
    pnpm prune --prod

FROM node:22-bookworm-slim AS runner

WORKDIR /app

RUN apt-get update && \
    apt-get install -y --no-install-recommends curl && \
    rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    API_PORT=4000 \
    DATABASE_PATH=/data/autostep.db

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/tools/package.json ./packages/tools/package.json
COPY --from=builder /app/packages/tools/dist ./packages/tools/dist
COPY --from=builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/api/drizzle ./apps/api/drizzle
COPY --from=builder /app/prompts ./prompts
COPY --from=builder /app/data/activity.json ./data/activity.json
COPY --from=builder /app/data/sample-events.json ./data/sample-events.json

RUN mkdir -p /data

EXPOSE 4000

HEALTHCHECK --interval=10s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:4000/api/v1/health || exit 1

CMD ["sh", "-c", "node /app/apps/api/dist/db/migrate.js && node /app/apps/api/dist/index.js"]
