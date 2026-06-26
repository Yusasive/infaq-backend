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

# ── Build ─────────────────────────────────────────────────────────────────────
FROM deps AS builder
COPY . .
RUN pnpm --filter @infaq/types build
RUN pnpm --filter @infaq/api prisma:generate
RUN pnpm build
# Compile seed script to plain JS so it can run in the production image without ts-node
WORKDIR /app/apps/api
RUN npx tsc --project tsconfig.seed.json --outDir ./dist/prisma --rootDir ./prisma
WORKDIR /app

# ── Production image ──────────────────────────────────────────────────────────
FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json            ./apps/api/
COPY packages/types/package.json      ./packages/types/
COPY packages/validators/package.json ./packages/validators/
COPY packages/config/package.json     ./packages/config/

# Fresh prod-only install so all pnpm symlinks resolve correctly
RUN pnpm install --frozen-lockfile --prod

# Install prisma CLI globally for reliable migration execution
RUN npm install -g prisma@5

COPY --from=builder /app/apps/api/dist       ./apps/api/dist
COPY --from=builder /app/apps/api/prisma     ./apps/api/prisma
COPY --from=builder /app/apps/api/infaq.jpg  ./apps/api/infaq.jpg
COPY --from=builder /app/packages/types/dist ./packages/types/dist
# Copy generated Prisma client (standard location)
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma

# pnpm's @prisma/client loads enums from its own virtual store path
# (.pnpm/@prisma+client@X/node_modules/.prisma/client), not the root .prisma.
# Sync the generated client there so CauseType / GivingType are defined.
RUN node -e " \
  const fs = require('fs'), p = require('path'); \
  const base = '/app/node_modules/.pnpm'; \
  const entry = fs.readdirSync(base).find(d => d.startsWith('@prisma+client@')); \
  if (entry) { \
    const dest = p.join(base, entry, 'node_modules/.prisma/client'); \
    fs.mkdirSync(dest, { recursive: true }); \
    fs.cpSync('/app/node_modules/.prisma/client', dest, { recursive: true, force: true }); \
    console.log('Synced Prisma client to', dest); \
  } \
"

WORKDIR /app/apps/api

EXPOSE 3001

CMD ["sh", "-c", "prisma migrate deploy --schema=./prisma/schema.prisma && node dist/main"]
