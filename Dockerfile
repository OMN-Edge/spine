# The Spine server and the built web app. It holds accounts, the sealed vault and shares; records are read and kept on the device.
# Pinned by digest (the multi-architecture index, 2026-10-25), so a rebuild is the same Node and the same Debian. To move it: read the new digest of
# node:22-bookworm-slim from the registry (Docker-Content-Digest of its index), put it here, build both images, and run the checks.
# The build runs on the machine's own architecture (`--platform=$BUILDPLATFORM`): what it makes is JavaScript and the same on every one (docs/verify-build.md), and the web app's bundler
# (esbuild, a Go program) crashes when an Apple-silicon machine runs it emulated as amd64 to build for Cloud Run. Only the packages the server runs are installed for the target (`deps`).
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d AS build
# better-sqlite3 compiles when no prebuilt binary fits the platform
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# core, billing-client, billing-service, chat-kit, server and web are npm workspaces: one lockfile at the root, one install, and core and billing are built before the server, chat-kit before the web app
COPY package.json package-lock.json ./
COPY core/package.json core/
COPY billing/client/package.json billing/client/
COPY billing/service/package.json billing/service/
COPY chat-kit/package.json chat-kit/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
COPY core core
COPY billing/client billing/client
COPY billing/service billing/service
COPY chat-kit chat-kit
COPY server server
COPY web web
# The commit the web app says it is (docs/verify-build.md); an image has no .git to ask: docker build --build-arg SPINE_COMMIT=$(git rev-parse HEAD) .
ARG SPINE_COMMIT
ENV SPINE_COMMIT=$SPINE_COMMIT
RUN npm run build
# Every entry point is started once, as it will be, before the image is made. Test support is not built into core/dist or server/dist at all.
RUN npm run smoke -w spine-server

# What the server runs, without the build tools or the web app's own packages (they are in web/dist now), installed for the architecture the image is for
# (better-sqlite3 compiles when no prebuilt binary fits it)
FROM node:22-bookworm-slim@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d AS deps
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY core/package.json core/
COPY billing/client/package.json billing/client/
COPY billing/service/package.json billing/service/
COPY chat-kit/package.json chat-kit/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev --workspace spine-server

FROM node:22-bookworm-slim@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d
# The server parses and renders nothing (the device's core does, in the browser), so there is no poppler or Tesseract here: they exist only for the tests that run the whole app on Node.
RUN mkdir /data /backups && chown node:node /data /backups
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=build /app/core/package.json core/
COPY --from=build /app/core/dist core/dist
COPY --from=build /app/billing/client/package.json billing/client/
COPY --from=build /app/billing/client/dist billing/client/dist
COPY --from=build /app/billing/service/package.json billing/service/
COPY --from=build /app/billing/service/dist billing/service/dist
COPY --from=build /app/server/package.json server/
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/web/dist web/dist
# The privacy notice, terms and intended purpose the app serves; mount your own over this or set SPINE_LEGAL_DIR
COPY docs/legal docs/legal
# The guides for whoever builds a clinic's app: the developer page and the documentation's MCP server read them (server/src/apps/guides.ts).
COPY docs/integrations.md docs/clinic-backbone.md docs/
USER node
ENV NODE_ENV=production DATA_DIR=/data
WORKDIR /app/server
CMD ["node", "dist/index.js"]
