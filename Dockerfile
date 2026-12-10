FROM node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS base
COPY --from=ghcr.io/pnpm/pnpm:12.28.0@sha256:197e2c8e9860be69d4ce0f7dd1bc856673f1fa5419da3df474049daf2d74d024 /opt/pnpm /opt/pnpm
RUN ln -s /opt/pnpm/pnpm /usr/local/bin/pnpm
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json biome.json ./
COPY packages ./packages
COPY apps ./apps

FROM base AS dependencies
RUN pnpm install --frozen-lockfile

FROM dependencies AS web-build
RUN pnpm --filter @hub/web build

FROM base AS production-dependencies
RUN pnpm install --prod --frozen-lockfile

FROM node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS runtime
ENV NODE_ENV=production HOST=127.0.0.1 PORT=3000 MCP_PORT=3001 \
    SQLITE_PATH=/app/data/db/coach.sqlite WIKI_PATH=/app/data/athlete_wiki
RUN apt-get update && apt-get install -y --no-install-recommends nginx tini util-linux && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=production-dependencies --chown=node:node /app/packages ./packages
COPY --from=production-dependencies --chown=node:node /app/apps/api ./apps/api
COPY --from=production-dependencies --chown=node:node /app/apps/mcp ./apps/mcp
COPY --from=production-dependencies --chown=node:node /app/package.json ./package.json
COPY --chown=node:node scripts/initialize.ts ./scripts/initialize.ts
RUN mkdir -p /app/data/db /app/data/athlete_wiki && chown -R node:node /app/data
COPY deploy/nginx.conf /etc/nginx/nginx.conf
COPY --chown=node:node deploy/start.sh deploy/healthcheck.ts ./deploy/
COPY deploy/entrypoint.sh ./deploy/entrypoint.sh
COPY --from=web-build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=20s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "deploy/healthcheck.ts"]
ENTRYPOINT ["/usr/bin/tini", "--", "bash", "/app/deploy/entrypoint.sh"]
CMD ["bash", "deploy/start.sh"]
