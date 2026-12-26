# Stage 1: Install full dependencies & build single deployable Node service + frontend bundle
FROM node:22-alpine AS builder
WORKDIR /app

# OpenSSL & CA certificates are required by Prisma 6 engines on Alpine Linux
RUN apk add --no-cache openssl ca-certificates

COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --include=dev

COPY . .
RUN ./node_modules/.bin/prisma generate && npm run build

# Stage 2: Minimal production runtime image with pinned Prisma CLI for safe migrations
FROM node:22-alpine AS runner
WORKDIR /app

RUN apk add --no-cache openssl ca-certificates

COPY package.json package-lock.json ./
COPY prisma ./prisma
# Install production deps + pinned prisma@6.19.3 CLI (prevents runtime npx downloading Prisma 8+)
RUN npm ci --omit=dev && npm install --no-save --no-audit --no-fund prisma@6.19.3 && ./node_modules/.bin/prisma generate

COPY --from=builder /app/dist ./dist

ENV NODE_ENV=production
ENV PORT=4000

RUN chown -R node:node /app
USER node

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Applies non-destructive migrations safely before starting the single Node service
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && node dist/server/server/src/index.js"]
