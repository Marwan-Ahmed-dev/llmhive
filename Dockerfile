# syntax=docker/dockerfile:1.7

ARG NODE_IMAGE=node:20-bookworm-slim

FROM ${NODE_IMAGE} AS deps
WORKDIR /app

# better-sqlite3 is a native module; on slim images without a usable prebuilt
# binary (notably the linux/arm64 leg under QEMU) it compiles from source via
# node-gyp, which needs Python + a C++ toolchain. These live only in the build
# stages — the runtime image copies the already-compiled node_modules.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
COPY client/package.json ./client/
# NOTE: www/ (the SaaS marketing site) is deliberately NOT copied here.
# It is a separate Astro workspace deployed as a static site, and its
# dependencies (astro, tailwind) are ~170 MB that the runtime image
# would never use. Because the root package.json lists `www` as a
# workspace, `npm ci` simply skips it when the directory is absent.
#
# Consequence: the image must build with `npm run build:app` (server +
# dashboard), NOT the root `npm run build` — the latter also builds www
# and would fail with `'astro' is not recognized` because astro was
# never installed. See server/src/__tests__/deploy/dockerfile.test.ts,
# which pins this contract.

RUN npm ci

FROM deps AS build
WORKDIR /app

COPY . .

# build:app = server + dashboard only. The www marketing site is a
# separate artifact (see the note above).
RUN npm run build:app
RUN npm prune --omit=dev

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3001

COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/shared ./shared
COPY --from=build --chown=node:node /app/server/package.json ./server/package.json
COPY --from=build --chown=node:node /app/server/dist ./server/dist
COPY --from=build --chown=node:node /app/client/dist ./client/dist
# Post-F6 (2026-07-24) — ship the CLI alongside the server. Operators
# can `docker exec -it <container> node bin/llmhive.mjs models` to
# inspect the catalog without bringing up a separate shell session
# on the host.
COPY --from=build --chown=node:node /app/bin ./bin

RUN mkdir -p /app/server/data && chown -R node:node /app/server/data

USER node

EXPOSE 3001
VOLUME ["/app/server/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/api/ping').then((res) => { if (!res.ok) process.exit(1); }).catch(() => process.exit(1));"

CMD ["node", "server/dist/index.js"]
