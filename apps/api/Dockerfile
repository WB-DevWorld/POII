FROM public.ecr.aws/docker/library/node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /app
RUN npm install -g pnpm@11.19.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/mcp-tools/package.json packages/mcp-tools/package.json
RUN pnpm install --frozen-lockfile
COPY packages/contracts packages/contracts
COPY packages/mcp-tools packages/mcp-tools
COPY apps/api apps/api
# The reading child's launcher (apps/api/src/file-reading/limit-data.sh, ADR-0025 §8) is the one file in the API's
# dist/ that tsc does not write: its build copies it. Without it every file reading on Linux is POII's own failure, so
# an image whose build lost it stops here.
RUN pnpm --filter @poii/contracts build && pnpm --filter @poii/mcp-tools build && pnpm --filter @poii/api build \
  && test -f apps/api/dist/file-reading/limit-data.sh

# What the image runs with: the production dependencies of @poii/api and of the workspace packages it imports, from
# the same lockfile, and nothing of the web app, the test tools or the TypeScript toolchain.
# --no-optional: better-auth lists next, react, react-dom and drizzle-kit as optional peer dependencies, and pnpm links
# them because the workspace has them (web, and the API's own dev tools), so a plain production install still carries
# Next, React, Playwright, drizzle-kit, esbuild and tsx. The API never loads them (it uses no better-auth integration for
# Next or React, and no drizzle-kit at run time). The other optional peers it does load (drizzle-orm's pg,
# better-auth's drizzle-orm, @nestjs/core's @nestjs/platform-express and a few more) are installed anyway as regular
# dependencies and resolve, at the same versions, through pnpm's hoisted node_modules/.pnpm/node_modules. Besides
# those, it drops only @types/pg and pg-cloudflare, which pg loads on Cloudflare Workers alone. A package the API needs
# only as an optionalDependency (a platform binary, say) would be dropped too: make it a regular dependency.
FROM public.ecr.aws/docker/library/node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS prod-deps
WORKDIR /app
RUN npm install -g pnpm@11.19.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/mcp-tools/package.json packages/mcp-tools/package.json
RUN pnpm install --frozen-lockfile --prod --no-optional --filter "@poii/api..."
# onnxruntime-web (ADR-0028, search by meaning) ships every browser build, 150 MB; the API loads three files of it.
RUN cd "$(readlink -f apps/api/node_modules/onnxruntime-web)" && rm -rf docs lib \
  && find dist -type f ! -name ort.wasm.bundle.min.mjs ! -name ort-wasm-simd-threaded.mjs ! -name ort-wasm-simd-threaded.wasm -delete \
  && test -f dist/ort.wasm.bundle.min.mjs && test -f dist/ort-wasm-simd-threaded.mjs \
  && test -f dist/ort-wasm-simd-threaded.wasm

FROM public.ecr.aws/docker/library/node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
# The image runs `node` and nothing else (compose.dokploy.yaml, the Dokploy backup schedule), so the package managers
# the Node image ships stay in the build stages: npm, npx, corepack and Yarn. npm's own bundled packages were where
# every known vulnerability among the Node packages of this image sat (infra/scripts/image-vuln-scan.mjs, 2026-12-04).
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v*
# busybox, busybox-binsh and ssl_client 1.38.0-r9 in the base image carry CVE-2026-124747 (HIGH, fixed in r12); the
# newest node:24.24.0-alpine still ships r9 (2026-12-21), so the runtime stage takes Alpine's fixed packages. Drop this
# line once the base image ships them (infra/scripts/image-vuln-scan.mjs says so by passing without it).
RUN apk upgrade --no-cache busybox busybox-binsh ssl_client
ARG GIT_SHA=unknown
ENV NODE_ENV=production
ENV GIT_SHA=${GIT_SHA}
WORKDIR /app
# The workspace layout, as before: /app/node_modules holds the packages; each workspace its package.json (module type,
# exports) and its node_modules links, @poii/contracts and @poii/mcp-tools pointing at /app/packages; the compiled code
# in dist. Of apps/api/drizzle only the SQL files: `node dist/migrate.js` and /health/version read those; drizzle/meta
# is drizzle-kit's, for writing new migrations.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/packages ./packages
COPY --from=prod-deps /app/apps ./apps
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/mcp-tools/dist ./packages/mcp-tools/dist
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/drizzle/*.sql ./apps/api/drizzle/
# The app runs as the image's unprivileged user `node` (uid 1000) and can write only to the storage directory; the code
# stays owned by root. A new volume mounted at /data/storage starts with this directory's owner; an existing one is
# re-owned by the storage-init step of compose.dokploy.yaml.
RUN mkdir -p /data/storage && chown node:node /data/storage
ENV POII_STORAGE_LOCAL_DIR=/data/storage
WORKDIR /app/apps/api
USER node
EXPOSE 3001
# ADR-0025 §8: SIGUSR1 opens the inspector of a Node process, and a signal needs no permission. The reading child cannot
# send one (file-reading/harden.ts); this flag means the API would not open an inspector even if something did.
CMD ["node", "--disable-sigusr1", "dist/main.js"]
