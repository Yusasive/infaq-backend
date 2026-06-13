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

# ── Production image ──────────────────────────────────────────────────────────
FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json            ./apps/api/
COPY packages/types/package.json      ./packages/types/
COPY packages/validators/package.json ./packages/validators/
COPY packages/config/package.json     ./packages/config/

# Fresh prod-only install so all pnpm symlinks are correctly resolved
RUN pnpm install --frozen-lockfile --prod

# Install prisma CLI globally for reliable migration execution
RUN npm install -g prisma@5

COPY --from=builder /app/apps/api/dist       ./apps/api/dist
COPY --from=builder /app/apps/api/prisma     ./apps/api/prisma
COPY --from=builder /app/packages/types/dist ./packages/types/dist
# Generated Prisma client (query engine + JS bindings)
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma

WORKDIR /app/apps/api

EXPOSE 3001

CMD ["sh", "-c", "prisma migrate deploy --schema=./prisma/schema.prisma && node dist/main"]
