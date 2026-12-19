#!/usr/bin/env bash
# Starts the Storage Gateway, the API, and the Portal and Cinema apps when the repo has them.
# With LUMAVAULT_DEV_DOWNLOADER=true it also starts the Cinema downloader behind the Surfshark
# VPN, which needs the VPN settings in .env. Postgres and Mailpit must already be running
# (docker compose up -d). Output is prefixed with each service's name, and Ctrl-C stops
# everything. Any setting below can be overridden from the main checkout's .env or this
# checkout's .env.local (see load_env). The secrets are development values only.
set -euo pipefail

cd "$(dirname "$0")/.."
# shellcheck source=scripts/services.sh
source scripts/services.sh
load_env

# Ports.
: "${GATEWAY_PORT:=8080}"
: "${PORT:=4000}"
: "${PORTAL_PORT:=3000}"
: "${CINEMA_PORT:=3002}"
# The downloader's Play now relay, published on localhost by docker-compose.downloader.yml.
: "${RELAY_PORT:=8081}"

# Postgres from docker-compose.yml, with the same default credentials.
: "${POSTGRES_USER:=lumavault}"
: "${POSTGRES_PASSWORD:=lumavault}"
: "${POSTGRES_DB:=lumavault}"
: "${DATABASE_URL:=postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@localhost:5432/${POSTGRES_DB}}"

# Every git worktree shares the one Postgres, so every worktree also uses the main checkout's
# Gateway store. Otherwise rows in Postgres point at objects missing from a worktree's own store.
# Run one Gateway at a time on it: each keeps its own in-memory index and runs its own chunk GC.
: "${LUMAVAULT_DATA_DIR:=$(main_checkout_dir)/.lumavault}"

# The Gateway and the API must share the ticket secret and service key. The API wants each
# secret to be at least 32 bytes.
: "${LUMAVAULT_TICKET_SECRET:=dev-only-ticket-secret-0123456789abcdef}"
: "${LUMAVAULT_SERVICE_KEY:=dev-only-service-key-0123456789abcdef}"
: "${BETTER_AUTH_SECRET:=dev-only-better-auth-secret-0123456789abcdef}"
# The API and the downloader's relay must share the relay secret.
: "${LUMAVAULT_RELAY_SECRET:=dev-only-relay-secret-0123456789abcdef}"

: "${LUMAVAULT_GATEWAY_URL:=http://localhost:${GATEWAY_PORT}}"
: "${LUMAVAULT_PORTAL_URL:=http://localhost:${PORTAL_PORT}}"
: "${LUMAVAULT_RELAY_URL:=http://localhost:${RELAY_PORT}}"
: "${LUMAVAULT_WEB_ORIGINS:=http://localhost:${PORTAL_PORT},http://localhost:3001,http://localhost:${CINEMA_PORT},http://localhost:3003}"
# Mailpit catches every email; read them at http://localhost:8025.
: "${SMTP_URL:=smtp://localhost:1025}"

export DATABASE_URL LUMAVAULT_DATA_DIR PORT LUMAVAULT_TICKET_SECRET LUMAVAULT_SERVICE_KEY BETTER_AUTH_SECRET \
  LUMAVAULT_RELAY_SECRET LUMAVAULT_RELAY_URL LUMAVAULT_GATEWAY_URL LUMAVAULT_PORTAL_URL LUMAVAULT_WEB_ORIGINS SMTP_URL

if downloader_enabled; then
  require_downloader_env
fi

# Generated stubs, dependencies, and the web SDK build, each only if out of date.
make core/gen/.proto-stamp node_modules/.modules.yaml sdk/web/dist/index.js

start gateway go run ./core/cmd/lumavault -addr ":${GATEWAY_PORT}"
# Development is the only mode where the API may run without SMTP and print sign-in links.
start api env NODE_ENV=development pnpm --dir apps/api dev
if [[ -f apps/portal/package.json ]]; then
  start portal env VITE_API_URL="http://localhost:${PORT}" VITE_GATEWAY_URL="${LUMAVAULT_GATEWAY_URL}" VITE_PORTAL_URL="${LUMAVAULT_PORTAL_URL}" \
    pnpm --dir apps/portal exec vite --port "${PORTAL_PORT}" --strictPort
fi
if [[ -f apps/cinema/web/package.json ]]; then
  start cinema env VITE_API_URL="http://localhost:${PORT}" VITE_PORTAL_URL="${LUMAVAULT_PORTAL_URL}" \
    VITE_CINEMA_URL="http://localhost:${CINEMA_PORT}" \
    pnpm --dir apps/cinema/web exec vite --port "${CINEMA_PORT}" --strictPort
fi

if downloader_enabled; then
  start_downloader
fi

echo "Gateway  http://localhost:${GATEWAY_PORT}"
echo "API      http://localhost:${PORT}"
[[ -f apps/portal/package.json ]] && echo "Portal   ${LUMAVAULT_PORTAL_URL}"
[[ -f apps/cinema/web/package.json ]] && echo "Cinema   http://localhost:${CINEMA_PORT}"
echo "Mailpit  http://localhost:8025"
if downloader_enabled; then
  echo "Downloader through the VPN (logs prefixed [downloader]), Play now relay ${LUMAVAULT_RELAY_URL}"
fi

wait_for_services
