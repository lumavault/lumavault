// How often a playing video saves its position.
export const PROGRESS_REPORT_INTERVAL_MS = 10_000

// Codec and container names sent in PlaybackCapabilities, each with the MIME type probed to detect it.
export const VIDEO_CODEC_PROBES: Record<string, string> = {
  h264: 'video/mp4; codecs="avc1.640028"',
  hevc: 'video/mp4; codecs="hvc1.1.6.L120.90"',
  av1: 'video/mp4; codecs="av01.0.08M.08"',
  vp9: 'video/mp4; codecs="vp09.00.40.08"',
}

export const AUDIO_CODEC_PROBES: Record<string, string> = {
  aac: 'audio/mp4; codecs="mp4a.40.2"',
  opus: 'audio/mp4; codecs="opus"',
  ac3: 'audio/mp4; codecs="ac-3"',
  eac3: 'audio/mp4; codecs="ec-3"',
  flac: 'audio/mp4; codecs="flac"',
}

export const CONTAINER_PROBES: Record<string, string> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  hls: 'application/vnd.apple.mpegurl',
}

// MediaError codes meaning the browser cannot decode the file, rather than failing to fetch it.
export const MEDIA_ERR_DECODE = 3
export const MEDIA_ERR_SRC_NOT_SUPPORTED = 4
