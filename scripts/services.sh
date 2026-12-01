# Shared helpers for dev.sh and prod.sh. Source it from the repo root.

# Loads .env from the repo root, so it can override any default the caller sets after this.
load_env() {
  if [[ -f .env ]]; then
    set -a
    # shellcheck disable=SC1091
    source .env
    set +a
  fi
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
