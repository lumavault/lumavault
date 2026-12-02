#!/usr/bin/env bash
# Measures one relay against one source with a fresh temp folder.
# Usage: ./bench.sh go|node SOURCE [RATE_BYTES_PER_SEC]
# Prints open time, time to first decoded frame, two far seeks, peak memory,
# and disk use. ffmpeg stands in for the player: it reads the relay URL with
# ranges the same way a video tag does and decodes one frame.
set -euo pipefail
cd "$(dirname "$0")"

relay=$1
src=$2
rate=${3:-0}
wait_full=${WAIT_FULL:-120}
tmp=$(mktemp -d "${TMPDIR:-/tmp}/relay-bench-XXXX")

case $relay in
  go)
    (cd go && go build -o "$tmp/relay-go" .)
    port=8790
    "$tmp/relay-go" -addr 127.0.0.1:$port -dir "$tmp/data" -rate "$rate" -web web ${NO_WEBSEED:+-no-webseed} ${RELAY_ARGS:-} >"$tmp/relay.log" 2>&1 &
    ;;
  node)
    port=8791
    node node/relay.mjs --addr 127.0.0.1:$port --dir "$tmp/data" --rate "$rate" --web web ${NO_WEBSEED:+--no-webseed} ${RELAY_ARGS:-} >"$tmp/relay.log" 2>&1 &
    ;;
  *) echo "relay must be go or node" >&2; exit 2 ;;
esac
pid=$!
trap 'kill $pid $sampler 2>/dev/null || true; [[ -n ${KEEP_LOG:-} ]] && cp "$tmp/relay.log" "$KEEP_LOG"; rm -rf "$tmp"' EXIT
base=http://127.0.0.1:$port
until curl -sf "$base/health" >/dev/null; do sleep 0.2; done

# Sample resident memory every half second.
(while kill -0 $pid 2>/dev/null; do ps -o rss= -p $pid; sleep 0.5; done) >"$tmp/rss" &
sampler=$!

now() { python3 -c 'import time; print(time.time())'; }
since() { python3 -c "import time; print(f'{(time.time()-$1)*1000:.0f}')"; }

t=$(now)
info=$(curl -sS --fail-with-body "$base/open?src=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$src")")
echo "open_ms=$(since "$t") $info"
id=$(python3 -c 'import json,sys;print(json.loads(sys.argv[1])["id"])' "$info")
url=$base/stream/$id

frame() {
  local at=$1 t
  t=$(now)
  if ffmpeg -nostdin -v error -ss "$at" -i "$url" -map 0:v:0 -frames:v 1 -f null - 2>"$tmp/ff.err"; then
    echo "frame_at_${at}s_ms=$(since "$t")"
  else
    echo "frame_at_${at}s failed: $(tail -1 "$tmp/ff.err")"
  fi
}
frame 0
frame 700
frame 300

# Let the download run, then report how far it got.
t=$(now)
while :; do
  st=$(curl -sf "$base/status/$id")
  done_b=$(python3 -c 'import json,sys;s=json.loads(sys.argv[1]);print(int(s["downloaded"]>=s["size"]))' "$st")
  [[ $done_b == 1 ]] && break
  (( $(python3 -c "import time;print(int(time.time()-$t))") >= wait_full )) && break
  sleep 2
done
echo "after_${wait_full}s_or_done_ms=$(since "$t") status=$(python3 -c 'import json,sys;s=json.loads(sys.argv[1]);print(s["downloaded"],"/",s["size"],"rate",s["rateBps"],"peers",s["peers"])' "$st")"
echo "disk=$(du -sh "$tmp/data" | cut -f1)"
echo "peak_rss_mib=$(sort -n "$tmp/rss" | tail -1 | awk '{printf "%.0f", $1/1024}')"
