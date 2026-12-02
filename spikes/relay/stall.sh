#!/usr/bin/env bash
# Stall test: plays through a relay at real time from slowserve, freezes the
# source for STALL seconds, then resumes, and reports how the player and
# relay behaved. Needs slowserve running on 127.0.0.1:8799 (see README).
# Usage: STALL=90 ./stall.sh go|node [FILE]
set -euo pipefail
cd "$(dirname "$0")"

relay=$1
file=${2:-sintel-2048-surround.mkv}
stall=${STALL:-90}
tmp=$(mktemp -d "${TMPDIR:-/tmp}/relay-stall-XXXX")
case $relay in
  go)
    (cd go && go build -o "$tmp/relay-go" .)
    port=8790
    "$tmp/relay-go" -addr 127.0.0.1:$port -dir "$tmp/data" -web web >"$tmp/relay.log" 2>&1 &
    ;;
  node)
    port=8791
    node node/relay.mjs --addr 127.0.0.1:$port --dir "$tmp/data" --web web >"$tmp/relay.log" 2>&1 &
    ;;
esac
pid=$!
trap 'curl -s http://127.0.0.1:8799/resume >/dev/null; kill $pid $player 2>/dev/null || true; rm -rf "$tmp"' EXIT
base=http://127.0.0.1:$port
until curl -sf "$base/health" >/dev/null; do sleep 0.2; done
curl -s http://127.0.0.1:8799/resume >/dev/null
curl -sf "$base/open?src=http%3A%2F%2F127.0.0.1%3A8799%2F$file" >/dev/null

# ffmpeg -re reads at play speed, like a player that keeps a small buffer.
ffmpeg -nostdin -re -i "$base/stream/1" -map 0:v:0 -c copy -f null - -progress "$tmp/progress" -v error 2>"$tmp/ff.err" &
player=$!
pos() { grep out_time= "$tmp/progress" 2>/dev/null | tail -1 | cut -d= -f2 | cut -d. -f1; }

sleep 20
echo "before stall: player at $(pos)"
curl -s http://127.0.0.1:8799/stall >/dev/null
sleep "$stall"
echo "after ${stall}s stall: player at $(pos), player alive: $(kill -0 $player 2>/dev/null && echo yes || echo no)"
curl -s http://127.0.0.1:8799/resume >/dev/null
sleep 20
echo "20s after resume: player at $(pos), player alive: $(kill -0 $player 2>/dev/null && echo yes || echo no)"
echo "relay log lines about retries:"
grep -E "retrying|error" "$tmp/relay.log" | head -5 || true
tail -2 "$tmp/ff.err" || true
