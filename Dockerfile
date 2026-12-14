# Imagen única para los 9 componentes de backend; el servicio se elige con SERVICE (auth, user, productivity…)
FROM node:24-alpine AS deps
WORKDIR /app
RUN npm install -g pnpm@12
COPY package.json pnpm-lock.yaml* ./
RUN if [ -f pnpm-lock.yaml ]; then pnpm install --prod --frozen-lockfile; else pnpm install --prod; fi

FROM node:24-alpine
ENV NODE_ENV=production LOG_FORMAT=json
WORKDIR /app
RUN addgroup -S app && adduser -S app -G app && mkdir -p /data/files && chown -R app:app /data
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY packages ./packages
COPY services ./services
USER app
ARG SERVICE=gateway
ENV SERVICE=${SERVICE}
HEALTHCHECK --interval=20s --timeout=3s --retries=3 CMD wget -qO- "http://127.0.0.1:${PORT:-8080}/health" || exit 1
CMD ["sh", "-c", "node services/${SERVICE}/index.js"]
