# syntax=docker/dockerfile:1
FROM --platform=linux/arm64 node:24-alpine AS builder
WORKDIR /app
COPY package.json tsconfig.json ./
RUN npm install --no-audit --no-fund
COPY core ./core
COPY features ./features
COPY ui ./ui
COPY server.ts ./
RUN npm run build

FROM --platform=linux/arm64 node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN apk add --no-cache git \
    && addgroup -S -g 10001 sunday && adduser -S -u 10001 -G sunday sunday \
    && mkdir -p /data/uploads /data/db && chown -R sunday:sunday /data
COPY --from=builder --chown=sunday:sunday /app/package.json ./
COPY --from=builder --chown=sunday:sunday /app/node_modules ./node_modules
COPY --from=builder --chown=sunday:sunday /app/dist ./dist
USER 10001:10001
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
