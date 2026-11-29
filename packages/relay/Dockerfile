# packages/relay/Dockerfile — build from repo root: docker build -f packages/relay/Dockerfile .
# The monorepo runs on tsx (tsconfig noEmit), so the relay is NOT compiled:
# install the relay + PWA deps only (tsx is a devDependency; no Electron) and run `pnpm start` (tsx src/main.ts).
FROM node:22-slim AS build
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile --filter "@af/relay..." --filter "@af/relay-ui..."
# PWA emits a real dist/ via vite; the relay serves it (RELAY_UI_DIR).
RUN pnpm --filter @af/relay-ui build

FROM node:22-slim AS run
RUN corepack enable
WORKDIR /app
COPY --from=build /app /app
ENV RELAY_UI_DIR=/app/packages/relay-ui/dist
WORKDIR /app/packages/relay
CMD ["pnpm", "start"]
