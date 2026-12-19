# syntax=docker/dockerfile:1
# Caddy serving the Portal and Cinema builds, and proxying the api, storage and relay
# subdomains to their containers (see web/Caddyfile for the settings it reads). The build
# context is the repo root, and sdk/web/src/gen must exist first: run make proto. The bundles
# are plain files, so they build once on the build machine's own architecture and only the
# Caddy stage runs per architecture.
FROM caddy:2.11-builder-alpine AS caddy
# The Cloudflare DNS module lets the home-network storage entrance get its certificate without
# being reachable from the internet (web/lan.Caddyfile).
RUN xcaddy build --with github.com/caddy-dns/cloudflare@v0.2.4

FROM --platform=$BUILDPLATFORM node:26-alpine3.24 AS build
RUN npm install --global pnpm@12.21.0
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY sdk/web/package.json sdk/web/
COPY packages/ui/package.json packages/ui/
COPY apps/portal/package.json apps/portal/
COPY apps/cinema/web/package.json apps/cinema/web/
RUN pnpm install --frozen-lockfile --filter @lumavault/portal... --filter @lumavault/cinema...
COPY sdk/web/ sdk/web/
COPY packages/ui/ packages/ui/
COPY apps/portal/ apps/portal/
COPY apps/cinema/web/ apps/cinema/web/
RUN test -d sdk/web/src/gen || { echo "sdk/web/src/gen is missing: run make proto first" >&2; exit 1; }
RUN pnpm --filter @lumavault/sdk run build \
	&& pnpm --filter @lumavault/portal run build \
	&& pnpm --filter @lumavault/cinema run build

FROM caddy:2.11-alpine
COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
# The home-network entrance keeps its certificates in /data, so a new volume must be writable.
RUN addgroup -g 10001 lumavault && adduser -D -H -u 10001 -G lumavault lumavault \
	&& chown -R 10001:10001 /data /config
COPY deploy/docker/web/Caddyfile /etc/caddy/Caddyfile
COPY deploy/docker/web/lan.Caddyfile /etc/caddy/lan.Caddyfile
COPY deploy/docker/web/config.js /etc/caddy/runtime/config.js
COPY --from=build /src/apps/portal/dist /srv/portal
COPY --from=build /src/apps/cinema/web/dist /srv/cinema
USER 10001:10001
EXPOSE 8090
# Renders the runtime config, so a missing LUMAVAULT_DOMAIN shows up as unhealthy.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
	CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8090/healthz"]
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
