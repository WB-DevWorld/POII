FROM public.ecr.aws/docker/library/node:24.22.3-alpine AS build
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
RUN pnpm --filter @poii/contracts build && pnpm --filter @poii/mcp-tools build && pnpm --filter @poii/api build

FROM public.ecr.aws/docker/library/node:24.22.3-alpine
ARG GIT_SHA=unknown
ENV NODE_ENV=production
ENV GIT_SHA=${GIT_SHA}
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/contracts ./packages/contracts
COPY --from=build /app/packages/mcp-tools ./packages/mcp-tools
COPY --from=build /app/apps/api ./apps/api
# The app runs as the image's unprivileged user `node` (uid 1000) and can write only to the storage directory; the code
# stays owned by root. A new volume mounted at /data/storage starts with this directory's owner; an existing one is
# re-owned by the storage-init step of compose.dokploy.yaml.
RUN mkdir -p /data/storage && chown node:node /data/storage
ENV POII_STORAGE_LOCAL_DIR=/data/storage
WORKDIR /app/apps/api
USER node
EXPOSE 3001
CMD ["node", "dist/main.js"]
