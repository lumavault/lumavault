#!/usr/bin/env bash
# Builds LumaVault for a public domain and serves it through Caddy with automatic HTTPS.
# Each service gets a subdomain of LUMAVAULT_DOMAIN (see deploy/caddy/Caddyfile and
# docs/CUSTOM_DOMAIN.md). Postgres and Mailpit must already be running (docker compose up -d).
# Set LUMAVAULT_DOMAIN and the three secrets in .env at the repo root. Pass "build" to only
# build, without starting anything.
set -euo pipefail

cd "$(dirname "$0")/.."
# shellcheck source=scripts/services.sh
source scripts/services.sh
load_env

: "${LUMAVAULT_DOMAIN:?set LUMAVAULT_DOMAIN in .env, for example example.com}"

# Ports on this machine. Only Caddy is reachable from outside, on 80 and 443.
: "${GATEWAY_PORT:=8080}"
: "${PORT:=4000}"

: "${POSTGRES_USER:=lumavault}"
: "${POSTGRES_PASSWORD:=lumavault}"
: "${POSTGRES_DB:=lumavault}"
: "${DATABASE_URL:=postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@localhost:5432/${POSTGRES_DB}}"

# Public URLs. The API signs browser stream and download links with LUMAVAULT_GATEWAY_URL,
# so it must be the public storage subdomain rather than localhost.
: "${LUMAVAULT_PORTAL_URL:=https://portal.${LUMAVAULT_DOMAIN}}"
: "${LUMAVAULT_CINEMA_URL:=https://cinema.${LUMAVAULT_DOMAIN}}"
: "${LUMAVAULT_API_URL:=https://api.${LUMAVAULT_DOMAIN}}"
: "${LUMAVAULT_GATEWAY_URL:=https://storage.${LUMAVAULT_DOMAIN}}"
: "${LUMAVAULT_WEB_ORIGINS:=${LUMAVAULT_PORTAL_URL},${LUMAVAULT_CINEMA_URL}}"
# Shares the sign-in cookie across every subdomain.
: "${LUMAVAULT_COOKIE_DOMAIN:=${LUMAVAULT_DOMAIN}}"
# Caddy adds the client address to X-Forwarded-For.
: "${LUMAVAULT_TRUST_PROXY:=true}"
# Mailpit by default, so sign-in emails land at http://localhost:8025 on this machine.
: "${SMTP_URL:=smtp://localhost:1025}"

export LUMAVAULT_DOMAIN GATEWAY_PORT PORT DATABASE_URL LUMAVAULT_PORTAL_URL LUMAVAULT_API_URL \
  LUMAVAULT_GATEWAY_URL LUMAVAULT_WEB_ORIGINS LUMAVAULT_COOKIE_DOMAIN LUMAVAULT_TRUST_PROXY \
  SMTP_URL

# Generated stubs, dependencies, and the web SDK build, each only if out of date.
make core/gen/.proto-stamp node_modules/.modules.yaml sdk/web/dist/index.js

mkdir -p bin
go build -o bin/lumavault ./core/cmd/lumavault
pnpm --dir apps/api run build
# Vite bakes these URLs into each bundle at build time.
VITE_API_URL="${LUMAVAULT_API_URL}" VITE_PORTAL_URL="${LUMAVAULT_PORTAL_URL}" \
  VITE_CINEMA_URL="${LUMAVAULT_CINEMA_URL}" pnpm --dir apps/portal run build
VITE_API_URL="${LUMAVAULT_API_URL}" VITE_PORTAL_URL="${LUMAVAULT_PORTAL_URL}" \
  VITE_CINEMA_URL="${LUMAVAULT_CINEMA_URL}" pnpm --dir apps/cinema/web run build

if [[ "${1:-}" == "build" ]]; then
  trap - EXIT
  echo "Built for ${LUMAVAULT_DOMAIN}"
  exit 0
fi

# Public deploys need real secrets, so there are no development defaults here.
: "${LUMAVAULT_TICKET_SECRET:?set LUMAVAULT_TICKET_SECRET in .env (openssl rand -hex 32)}"
: "${LUMAVAULT_SERVICE_KEY:?set LUMAVAULT_SERVICE_KEY in .env (openssl rand -hex 32)}"
: "${BETTER_AUTH_SECRET:?set BETTER_AUTH_SECRET in .env (openssl rand -hex 32)}"
export LUMAVAULT_TICKET_SECRET LUMAVAULT_SERVICE_KEY BETTER_AUTH_SECRET

if ! command -v caddy >/dev/null; then
  echo "caddy not found; install it with brew install caddy" >&2
  exit 1
fi

# Caddy is the only public front door, so the Gateway listens on localhost alone.
start gateway bin/lumavault -addr "127.0.0.1:${GATEWAY_PORT}"
start api pnpm --dir apps/api start
start caddy caddy run --config deploy/caddy/Caddyfile --adapter caddyfile

echo "Portal   ${LUMAVAULT_PORTAL_URL}"
echo "Cinema   ${LUMAVAULT_CINEMA_URL}"
echo "API      ${LUMAVAULT_API_URL}"
echo "Storage  ${LUMAVAULT_GATEWAY_URL}"
echo "Mailpit  http://localhost:8025"

wait_for_services
