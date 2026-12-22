#!/usr/bin/env bash
# Restarts the LumaVault stack on the NAS: takes every container down, brings it back up with
# the current compose.yaml and .env, and waits until all of them are healthy. Run it in the
# stack folder, beside compose.yaml and .env, after changing .env:
#   ./restart.sh
# Data lives in the bind-mounted folders, so taking the containers down loses nothing.
set -euo pipefail

# How long to wait for every container to report healthy after the restart.
HEALTH_TIMEOUT_SECONDS=180

cd "$(dirname "$0")"

fail() {
  echo "restart: $*" >&2
  exit 1
}

[ -f compose.yaml ] && [ -f .env ] || fail "run this in the stack folder, beside compose.yaml and .env"
[ "$#" -eq 0 ] || fail "usage: $0"

# The NAS user may not be in the docker group.
if docker info >/dev/null 2>&1; then
  docker=(docker)
else
  docker=(sudo docker)
fi

# Checked first, so a broken .env never takes the running stack down.
echo "restart: checking that compose.yaml accepts .env"
"${docker[@]}" compose config --quiet || fail "compose.yaml does not accept this .env. The stack is untouched."

# The downloader does not depend on the API, so down would stop both at once. Stopping it first
# lets it hand its running jobs back while the API still answers.
echo "restart: stopping the downloader so it hands its running jobs back to the API"
"${docker[@]}" compose stop downloader
echo "restart: taking the stack down"
"${docker[@]}" compose down
echo "restart: bringing the stack up"
"${docker[@]}" compose up -d || fail "the stack did not start. See docker compose logs."

echo "restart: waiting for every container to be healthy"
deadline=$((SECONDS + HEALTH_TIMEOUT_SECONDS))
while "${docker[@]}" compose ps --format '{{.Status}}' | grep -qE 'starting|unhealthy'; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    "${docker[@]}" compose ps
    fail "some containers are not healthy after $HEALTH_TIMEOUT_SECONDS seconds"
  fi
  sleep 5
done

"${docker[@]}" compose ps --format 'table {{.Service}}\t{{.Status}}'
echo "restart: done"
