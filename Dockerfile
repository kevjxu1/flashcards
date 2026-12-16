# syntax=docker/dockerfile:1

# Build stage: compiles the API and the client.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
# Install scripts are skipped: the build needs no native add-ons, and bundler binaries arrive as optional packages.
RUN npm ci --ignore-scripts
COPY tsconfig.base.json tsconfig.json ./
COPY packages packages
COPY apps apps
RUN npm run build

# Runtime stage: production dependencies of the API only, without the SQLite native module.
FROM node:24-slim AS runtime
ENV NODE_ENV=production \
    API_PORT=3000 \
    LOG_DIR=/var/log/flashcards
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/contracts packages/contracts
RUN npm ci --omit=dev --omit=optional --workspace=@flashcards/api \
    && npm cache clean --force \
    && mkdir -p /var/log/flashcards \
    && chown node:node /var/log/flashcards
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/web/dist apps/web/dist
USER node
EXPOSE 3000
# APP_MODE is deliberately not set here: it must be `ppe` or `production`, and it defaults to production.
CMD ["node", "apps/api/dist/main.js"]
