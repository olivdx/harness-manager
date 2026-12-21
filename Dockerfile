# One image for harness-migrate / harness-api / harness-web; each compose service picks its command.
# The MCP server is a stdio bundle that runs on the host and is not part of this image.
ARG NODE_VERSION=22

# --- deps: workspace install from manifests only (cache-friendly, no lifecycle scripts) ---
FROM node:${NODE_VERSION}-bookworm-slim AS deps
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/api/package.json packages/api/
COPY packages/core/package.json packages/core/
COPY packages/mcp/package.json packages/mcp/
COPY packages/web/package.json packages/web/
RUN pnpm install --frozen-lockfile --ignore-scripts

# --- build: generate the Prisma client, then build the dashboard ---
FROM deps AS build
COPY . .
RUN pnpm exec prisma generate
# The build cache is only for rebuilds: keep it out of the runtime copy.
RUN pnpm --filter @harness/web build && rm -rf packages/web/.next/cache

# --- runtime ---
# pnpm is not needed here: compose runs node_modules/.bin/prisma, next and node directly.
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000 4000
CMD ["node", "--import", "tsx", "packages/api/src/index.ts"]
