#!/usr/bin/env bash
# Converts MKV (or any other container) files to MP4 that the Cinema library accepts and
# browsers can play. Streams that are already compatible are copied, which takes seconds
# and keeps full quality; anything else is converted. Needs ffmpeg (brew install ffmpeg).
#
# Usage: scripts/mkv-to-mp4.sh movie.mkv [more.mkv ...]
# Writes movie.mp4 next to each input and never overwrites an existing file.
#
# Video: H.264 is copied, HEVC is copied and tagged hvc1 so Safari and Apple TV play it,
# anything else (VP9, AV1, MPEG-2, ...) is re-encoded to H.264, which is slow.
# Audio: every track is kept; AAC is copied, anything else (AC-3, DTS, TrueHD, FLAC, Opus)
# is converted to AAC, since Chrome and Firefox cannot play those in MP4.
# Subtitles and attachments are dropped, because Cinema does not show them yet.
set -euo pipefail

if [[ $# -eq 0 ]]; then
  echo "usage: $0 movie.mkv [more.mkv ...]" >&2
  exit 2
fi
for tool in ffmpeg ffprobe; do
  if ! command -v "$tool" >/dev/null; then
    echo "$tool not found; install it with: brew install ffmpeg" >&2
    exit 1
  fi
done

# Prints the codec name of every stream of one type (v or a), one per line.
codecs() {
  ffprobe -v error -select_streams "$1" -show_entries stream=codec_name -of csv=p=0 "$2"
}

convert() {
  local in=$1
  local out="${in%.*}.mp4"
  if [[ ! -f $in ]]; then
    echo "skip $in: no such file" >&2
    return 1
  fi
  if [[ -e $out ]]; then
    echo "skip $in: $out already exists" >&2
    return 1
  fi

  local video audio
  video=$(codecs v:0 "$in")
  audio=$(codecs a "$in" | paste -sd, -)

  local args=(-map 0:v:0)
  case $video in
    h264) args+=(-c:v copy) ;;
    hevc) args+=(-c:v copy -tag:v hvc1) ;;
    "")
      echo "skip $in: no video stream" >&2
      return 1
      ;;
    *) args+=(-c:v libx264 -crf 20 -preset slow -pix_fmt yuv420p) ;;
  esac
  # The trailing ? keeps files without audio working. Each track is decided on its own so
  # an AAC track is never re-encoded just because another track needs it.
  args+=(-map '0:a?')
  local i=0 codec
  for codec in ${audio//,/ }; do
    if [[ $codec == aac ]]; then
      args+=("-c:a:$i" copy)
    else
      args+=("-c:a:$i" aac "-b:a:$i" 192k)
    fi
    i=$((i + 1))
  done

  echo "$in: video=$video audio=${audio:-none} -> ${args[*]}"
  # Explicit returns, since the caller's || turns off set -e inside this function.
  ffmpeg -hide_banner -nostdin -loglevel error -stats -n -i "$in" "${args[@]}" \
    -movflags +faststart "$out" || return 1
  echo "wrote $out"
}

status=0
for file in "$@"; do
  convert "$file" || status=1
done
exit "$status"
