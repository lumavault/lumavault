# Shared helpers for dev.sh. Source it from the repo root.

# Prints the main checkout's root. In a worktree this is the checkout the worktree came from.
main_checkout_dir() {
  (cd "$(git rev-parse --git-common-dir)/.." && pwd -P)
}

source_env_file() {
  if [[ -f "$1" ]]; then
    set -a
    # shellcheck disable=SC1090
    source "$1"
    set +a
  fi
}

# Loads the main checkout's .env, then this checkout's .env.local on top, so worktrees need no
# copy of .env. Both override the environment and any default the caller sets after this. The
# downloader runs only from the main checkout, so in a worktree the main .env cannot turn it on;
# the worktree's .env.local or the environment still can.
load_env() {
  local main_dir downloader=${LUMAVAULT_DEV_DOWNLOADER-}
  main_dir=$(main_checkout_dir)
  source_env_file "$main_dir/.env"
  if [[ "$main_dir" != "$(pwd -P)" ]]; then
    LUMAVAULT_DEV_DOWNLOADER=$downloader
  fi
  source_env_file .env.local
}

# True when LUMAVAULT_DEV_DOWNLOADER=true turns on the Cinema downloader.
downloader_enabled() {
  [[ "${LUMAVAULT_DEV_DOWNLOADER:-}" == true ]]
}

# Each service runs in its own process group, so stopping it also stops what it started
# (go run's binary, tsx watch, vite).
set -m
pids=()

# Starts a service in the background with every output line prefixed by its name.
start() {
  local name=$1
  shift
  ("$@" 2>&1 | awk -v prefix="[$name] " '{ print prefix $0; fflush() }') &
  pids+=($!)
}

stop_all() {
  trap - EXIT
  for pid in ${pids[@]+"${pids[@]}"}; do
    kill -- "-$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  echo "Stopped"
}

# The downloader runs only behind the VPN, so the scripts refuse to start it without its
# settings. Call it before any slow build step, and only when the downloader is on.
require_downloader_env() {
  local missing=() var
  for var in SURFSHARK_WIREGUARD_PRIVATE_KEY SURFSHARK_WIREGUARD_ADDRESSES LUMAVAULT_DOWNLOADER_HOME_IP LUMAVAULT_DOWNLOADER_API_KEY; do
    [[ -n "${!var:-}" ]] || missing+=("$var")
  done
  if ((${#missing[@]})); then
    echo "Missing downloader VPN settings in .env: ${missing[*]}" >&2
    echo "Or leave the downloader off: unset LUMAVAULT_DEV_DOWNLOADER." >&2
    echo "See services/downloader/README.md for setup, and .env.example for every setting." >&2
    echo "No API key yet? Set LUMAVAULT_DOWNLOADER_API_KEY=placeholder and create a Downloader key in the Portal." >&2
    exit 1
  fi
}

# Starts the Cinema downloader behind the Surfshark VPN. A failed tunnel keeps the downloader
# from starting, which stops the caller through wait_for_services. Stopping the compose CLI
# leaves its containers running, so they are removed on exit too.
start_downloader() {
  trap stop_with_downloader EXIT
  start downloader env GATEWAY_PORT="${GATEWAY_PORT}" RELAY_PORT="${RELAY_PORT}" docker compose -f docker-compose.downloader.yml up --build
}

stop_with_downloader() {
  docker compose -f docker-compose.downloader.yml down >/dev/null 2>&1 || true
  stop_all
}

# Blocks until Ctrl-C, or until any one service exits so a crash is not hidden in the output.
wait_for_services() {
  while true; do
    for pid in ${pids[@]+"${pids[@]}"}; do
      if ! kill -0 "$pid" 2>/dev/null; then
        echo "A service exited; stopping the rest"
        exit 1
      fi
    done
    sleep 1
  done
}

trap stop_all EXIT
trap "exit 130" INT TERM
