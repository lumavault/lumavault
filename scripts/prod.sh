#!/usr/bin/env bash
# Builds LumaVault for a public domain and serves it through a Cloudflare Tunnel and Caddy.
# Each service gets a subdomain of LUMAVAULT_DOMAIN (see deploy/caddy/Caddyfile and
# docs/CUSTOM_DOMAIN.md). Postgres must already be running (docker compose up -d).
# Set LUMAVAULT_DOMAIN, SMTP_URL and the secrets in .env at the repo root; the API refuses to
# start without SMTP_URL, so sign-in emails reach real inboxes.
#   prod.sh tunnel   creates the tunnel and its DNS records, once
#   prod.sh build    builds without starting anything
#   prod.sh          builds and serves
set -euo pipefail

cd "$(dirname "$0")/.."
# shellcheck source=scripts/services.sh
source scripts/services.sh
load_env

: "${LUMAVAULT_DOMAIN:?set LUMAVAULT_DOMAIN in .env, for example example.com}"

# Ports on this machine. The tunnel reaches Caddy, and Caddy reaches the rest.
: "${GATEWAY_PORT:=8080}"
: "${PORT:=4000}"
: "${CADDY_PORT:=8090}"
: "${LUMAVAULT_TUNNEL:=lumavault}"
# The downloader's Play now relay, published on localhost by docker-compose.downloader.yml.
: "${RELAY_PORT:=8081}"
SUBDOMAINS=(portal cinema api storage relay)

if [[ "${1:-}" == "tunnel" ]]; then
  trap - EXIT
  command -v cloudflared >/dev/null || { echo "install cloudflared with brew install cloudflared" >&2; exit 1; }
  # Opens a browser to pick the domain, unless this machine is already signed in.
  [[ -f "${HOME}/.cloudflared/cert.pem" ]] || cloudflared tunnel login
  cloudflared tunnel info "${LUMAVAULT_TUNNEL}" >/dev/null 2>&1 || cloudflared tunnel create "${LUMAVAULT_TUNNEL}"
  for sub in "${SUBDOMAINS[@]}"; do
    cloudflared tunnel route dns --overwrite-dns "${LUMAVAULT_TUNNEL}" "${sub}.${LUMAVAULT_DOMAIN}"
  done
  echo "Tunnel ${LUMAVAULT_TUNNEL} is ready; run make prod"
  exit 0
fi

: "${POSTGRES_USER:=lumavault}"
: "${POSTGRES_DB:=lumavault}"
: "${DATABASE_URL:=postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD:-}@localhost:5432/${POSTGRES_DB}}"

# Public URLs. The API signs browser stream and download links with LUMAVAULT_GATEWAY_URL,
# so it must be the public storage subdomain rather than localhost.
: "${LUMAVAULT_PORTAL_URL:=https://portal.${LUMAVAULT_DOMAIN}}"
: "${LUMAVAULT_CINEMA_URL:=https://cinema.${LUMAVAULT_DOMAIN}}"
: "${LUMAVAULT_API_URL:=https://api.${LUMAVAULT_DOMAIN}}"
: "${LUMAVAULT_GATEWAY_URL:=https://storage.${LUMAVAULT_DOMAIN}}"
# Play now links point at the downloader's relay.
: "${LUMAVAULT_RELAY_URL:=https://relay.${LUMAVAULT_DOMAIN}}"
# The API's own Gateway calls stay on this machine instead of going out through Cloudflare.
: "${LUMAVAULT_GATEWAY_INTERNAL_URL:=http://127.0.0.1:${GATEWAY_PORT}}"
: "${LUMAVAULT_WEB_ORIGINS:=${LUMAVAULT_PORTAL_URL},${LUMAVAULT_CINEMA_URL}}"
# Shares the sign-in cookie across every subdomain.
: "${LUMAVAULT_COOKIE_DOMAIN:=${LUMAVAULT_DOMAIN}}"
# Caddy on this machine passes Cloudflare's visitor address in X-Forwarded-For.
: "${LUMAVAULT_TRUSTED_PROXIES:=127.0.0.1,::1}"

export LUMAVAULT_DOMAIN GATEWAY_PORT PORT CADDY_PORT RELAY_PORT DATABASE_URL LUMAVAULT_PORTAL_URL LUMAVAULT_API_URL \
  LUMAVAULT_GATEWAY_URL LUMAVAULT_RELAY_URL LUMAVAULT_GATEWAY_INTERNAL_URL LUMAVAULT_WEB_ORIGINS LUMAVAULT_COOKIE_DOMAIN LUMAVAULT_TRUSTED_PROXIES

if [[ "${1:-}" != "build" ]]; then
  require_downloader_env
  # The development password is public, so prod refuses to run with it.
  if [[ -z "${POSTGRES_PASSWORD:-}" || "${POSTGRES_PASSWORD}" == "lumavault" ]]; then
    cat >&2 <<EOF
POSTGRES_PASSWORD in .env is unset or the development default; set your own (openssl rand -hex 32).
Postgres keeps the password it was created with, so on an existing database also run
  docker compose exec postgres psql -U ${POSTGRES_USER} -d ${POSTGRES_DB} -c "ALTER USER ${POSTGRES_USER} PASSWORD 'your-new-password'"
then docker compose up -d so the backup service picks up the new password.
EOF
    exit 1
  fi
fi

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
: "${LUMAVAULT_RELAY_SECRET:?set LUMAVAULT_RELAY_SECRET in .env (openssl rand -hex 32)}"
export LUMAVAULT_TICKET_SECRET LUMAVAULT_SERVICE_KEY BETTER_AUTH_SECRET LUMAVAULT_RELAY_SECRET
# The Gateway refuses uploads once free disk space drops below this reserve. It has no default
# because it must fit this disk and leave room for the downloader's remux scratch.
: "${LUMAVAULT_FREE_SPACE_RESERVE:?set LUMAVAULT_FREE_SPACE_RESERVE in .env, such as 50GB}"
export LUMAVAULT_FREE_SPACE_RESERVE

for tool in caddy cloudflared; do
  if ! command -v "$tool" >/dev/null; then
    echo "$tool not found; install it with brew install $tool" >&2
    exit 1
  fi
done

# The tunnel is the only way in from outside, so the Gateway listens on localhost alone.
start gateway bin/lumavault -addr "127.0.0.1:${GATEWAY_PORT}"
start api pnpm --dir apps/api start
start caddy caddy run --config deploy/caddy/Caddyfile --adapter caddyfile
start tunnel cloudflared tunnel --no-autoupdate run --url "http://localhost:${CADDY_PORT}" "${LUMAVAULT_TUNNEL}"
start_downloader

echo "Portal   ${LUMAVAULT_PORTAL_URL}"
echo "Cinema   ${LUMAVAULT_CINEMA_URL}"
echo "API      ${LUMAVAULT_API_URL}"
echo "Storage  ${LUMAVAULT_GATEWAY_URL}"
echo "Relay    ${LUMAVAULT_RELAY_URL} (downloader through the VPN, logs prefixed [downloader])"

wait_for_services
