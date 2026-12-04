FROM public.ecr.aws/docker/library/node:24.23.0-alpine AS build
WORKDIR /app
ARG GIT_SHA=unknown
ENV NEXT_TELEMETRY_DISABLED=1
ENV GIT_SHA=${GIT_SHA}
RUN npm install -g pnpm@11.19.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/mcp-tools/package.json packages/mcp-tools/package.json
RUN pnpm install --frozen-lockfile
COPY packages/contracts packages/contracts
COPY apps/web apps/web
RUN pnpm --filter @poii/contracts build && pnpm --filter @poii/web build

FROM public.ecr.aws/docker/library/node:24.23.0-alpine
ARG GIT_SHA=unknown
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
ENV GIT_SHA=${GIT_SHA}
WORKDIR /app
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /app/apps/web/public ./apps/web/public
# The server runs as the image's unprivileged user `node` (uid 1000); the code stays owned by root. Every route is
# rendered on demand, so nothing is written at run time (checked with `docker diff` on 2026-11-30); the empty Next.js
# cache directory is the user's in case a later page caches data or images.
RUN mkdir -p apps/web/.next/cache && chown node:node apps/web/.next/cache
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
