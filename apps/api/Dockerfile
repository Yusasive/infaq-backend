FROM node:20-alpine AS base
RUN apk add --no-cache openssl wget
RUN npm install -g pnpm@9
WORKDIR /app

# ── Install all deps ──────────────────────────────────────────────────────────
FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json ./apps/api/
COPY packages/types/package.json ./packages/types/
COPY packages/validators/package.json ./packages/validators/
COPY packages/config/package.json ./packages/config/
RUN pnpm install --frozen-lockfile

# ── Build then prune to production deps ──────────────────────────────────────
FROM deps AS builder
COPY . .
RUN pnpm --filter @infaq/types build
RUN pnpm --filter @infaq/api prisma:generate
RUN pnpm build
RUN pnpm prune --prod

# ── Production image ──────────────────────────────────────────────────────────
FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PATH="/app/apps/api/node_modules/.bin:/app/node_modules/.bin:$PATH"

COPY package.json pnpm-workspace.yaml ./
COPY apps/api/package.json           ./apps/api/
COPY packages/types/package.json     ./packages/types/
COPY packages/validators/package.json ./packages/validators/
COPY packages/config/package.json    ./packages/config/

COPY --from=builder /app/node_modules          ./node_modules
COPY --from=builder /app/apps/api/dist         ./apps/api/dist
COPY --from=builder /app/apps/api/prisma       ./apps/api/prisma
COPY --from=builder /app/packages/types/dist   ./packages/types/dist

WORKDIR /app/apps/api

EXPOSE 3001

CMD ["sh", "-c", "node -e \"require('child_process').execFileSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy','--schema','./prisma/schema.prisma'],{stdio:'inherit',cwd:'/app/apps/api'})\" && node dist/main"]
