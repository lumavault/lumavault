#!/usr/bin/env bash
# Converts MKV (or any other container) files to MP4 that the Cinema library accepts and
# browsers can play. Streams that are already compatible are copied, which takes seconds
# and keeps full quality; anything else is converted. Needs ffmpeg (brew install ffmpeg).
#
# Usage: scripts/mkv-to-mp4.sh movie.mkv [more.mkv ...]
# Writes movie.mp4 next to each input and never overwrites an existing file.
#
# Video: H.264 is copied, HEVC is copied and tagged hvc1 so Safari and Apple TV play it,
# anything else (VP9, AV1, MPEG-2, ...) is re-encoded to H.264. On a Mac the re-encode runs
# on the GPU media engine, falling back to the CPU if that fails; elsewhere it uses the CPU.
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

# On an M5 Pro, VideoToolbox at q:v 65 matched libx264 at crf 20 on SSIM while running about
# four times faster and writing a smaller file.
GPU_VIDEO=(-c:v h264_videotoolbox -q:v 65 -profile:v high -pix_fmt yuv420p)
CPU_VIDEO=(-c:v libx264 -crf 20 -preset slow -pix_fmt yuv420p)
use_gpu=false
# Captured rather than piped to grep -q, which would trip pipefail when ffmpeg gets SIGPIPE.
encoders=$(ffmpeg -hide_banner -encoders 2>/dev/null || true)
if [[ $(uname -s) == Darwin && $encoders == *h264_videotoolbox* ]]; then
  use_gpu=true
fi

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

  # The base options are never empty, so expanding them is safe under set -u on bash 3.2.
  local base=(-hide_banner -nostdin -loglevel error -stats -n)
  local video_args gpu=false
  case $video in
    h264) video_args=(-c:v copy) ;;
    hevc) video_args=(-c:v copy -tag:v hvc1) ;;
    "")
      echo "skip $in: no video stream" >&2
      return 1
      ;;
    *)
      if $use_gpu; then
        gpu=true
        base+=(-hwaccel videotoolbox)
        video_args=("${GPU_VIDEO[@]}")
      else
        video_args=("${CPU_VIDEO[@]}")
      fi
      ;;
  esac
  # The trailing ? keeps files without audio working. Each track is decided on its own so
  # an AAC track is never re-encoded just because another track needs it.
  local audio_args=(-map '0:a?')
  local i=0 codec
  for codec in ${audio//,/ }; do
    if [[ $codec == aac ]]; then
      audio_args+=("-c:a:$i" copy)
    else
      audio_args+=("-c:a:$i" aac "-b:a:$i" 192k)
    fi
    i=$((i + 1))
  done

  echo "$in: video=$video audio=${audio:-none} -> ${video_args[*]} ${audio_args[*]}"
  # Explicit returns, since the caller's || turns off set -e inside this function.
  if ffmpeg "${base[@]}" -i "$in" -map 0:v:0 "${video_args[@]}" "${audio_args[@]}" \
    -movflags +faststart "$out"; then
    echo "wrote $out"
    return 0
  fi
  if ! $gpu; then
    return 1
  fi
  # VideoToolbox rejects some inputs, such as frames larger than its H.264 limit.
  echo "$in: GPU encode failed, retrying on the CPU" >&2
  rm -f "$out"
  ffmpeg -hide_banner -nostdin -loglevel error -stats -n -i "$in" -map 0:v:0 \
    "${CPU_VIDEO[@]}" "${audio_args[@]}" -movflags +faststart "$out" || return 1
  echo "wrote $out"
}

status=0
for file in "$@"; do
  convert "$file" || status=1
done
exit "$status"
