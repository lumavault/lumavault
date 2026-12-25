// Video codec names as PlaybackCapabilities lists them, each with the codec string the TV is
// asked about. The strings match the web player's probes: HEVC and AV1 as 4K 10-bit, the most
// demanding video in the library.
export const VIDEO_CODEC_PROBES: Record<string, string> = {
  h264: 'avc1.640028',
  hevc: 'hvc1.2.4.L153.B0',
  av1: 'av01.0.13M.10',
  vp9: 'vp09.00.40.08',
}

// Every stored video is fragmented MP4.
export const VIDEO_PROBE_MIME_TYPE = 'video/mp4'

// Picture sizes the TV is asked about, largest first. Google's library has no call that names the
// largest size, so the answer is the first of these the TV says it plays.
export const PICTURE_SIZE_PROBES = [
  { width: 3840, height: 2160 },
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
]

// Content type Google's library plays as HLS.
export const HLS_CONTENT_TYPE = 'application/x-mpegurl'

// Player events the debug overlay lists once it is on.
export const DEBUG_EVENT_CATEGORY = 'cast.framework.events.category.CORE'

// Tag on this page's own lines in the debug overlay.
export const DEBUG_LOG_TAG = 'LumaVault'
