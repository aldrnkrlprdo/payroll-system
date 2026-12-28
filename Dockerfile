# syntax=docker/dockerfile:1
# One image builds everything; the targets below are the runtime images.
#   api     the HTTP API            (docker build --target api .)
#   worker  background jobs         (same image as api, other command)
#   migrate applies database migrations, then exits
#   web     the SPA behind nginx, proxying /api to the api service

FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# ---- dependencies and build ------------------------------------------------
FROM base AS build
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/payroll-engine/package.json packages/payroll-engine/
COPY apps/api/prisma apps/api/prisma
RUN npm ci
COPY . .
RUN npm run build

# ---- migrations (needs the prisma CLI, a dev dependency) -------------------
FROM build AS migrate
WORKDIR /app/apps/api
USER node
CMD ["npx", "prisma", "migrate", "deploy"]

# ---- production dependencies only -------------------------------------------
FROM build AS prod-deps
RUN npm prune --omit=dev

# ---- api and worker ---------------------------------------------------------
FROM base AS api
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/package.json ./
COPY --from=build /app/apps/api/package.json apps/api/
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/api/prisma apps/api/prisma
RUN mkdir -p /app/storage && chown node:node /app/storage
WORKDIR /app/apps/api
ENV LOCAL_STORAGE_DIR=/app/storage API_HOST=0.0.0.0
USER node
EXPOSE 3100
CMD ["node", "dist/server.js"]

# ---- web --------------------------------------------------------------------
FROM nginx:1.27-alpine AS web
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
