# syntax=docker/dockerfile:1
FROM --platform=linux/arm64 node:24-alpine AS builder
WORKDIR /app
COPY package.json tsconfig.json ./
RUN npm ci 2>/dev/null || npm install --no-audit --no-fund
COPY src ./src
RUN npm run build

FROM --platform=linux/arm64 node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN addgroup -S -g 10001 sunday && adduser -S -u 10001 -G sunday sunday \
    && mkdir -p /storage && chown sunday:sunday /storage
COPY --from=builder --chown=sunday:sunday /app/package.json ./
COPY --from=builder --chown=sunday:sunday /app/dist ./dist
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
