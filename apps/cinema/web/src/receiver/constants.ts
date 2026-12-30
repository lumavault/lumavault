import type { TextTrackStyle } from './cast'

// Video codec names as PlaybackCapabilities lists them.
export const VIDEO_CODEC_NAMES = ['h264', 'hevc', 'av1', 'vp9'] as const
export type VideoCodecName = (typeof VIDEO_CODEC_NAMES)[number]

// Every stored video is fragmented MP4.
export const VIDEO_PROBE_MIME_TYPE = 'video/mp4'

export interface PictureSizeProbe {
  width: number
  height: number
  // The codec string asked about at this size, by codec name.
  codecs: Record<VideoCodecName, string>
}

// Picture sizes the TV is asked about, largest first. Google's library has no call that names the
// largest size, so the answer is the first of these the TV says it plays. Each codec string names
// the lowest level that carries the size, so a TV limited to 1080p is not asked about a 4K level.
// HEVC and AV1 are asked as 10-bit, which is how the library stores them.
export const PICTURE_SIZE_PROBES: readonly PictureSizeProbe[] = [
  {
    width: 3840,
    height: 2160,
    codecs: {
      h264: 'avc1.640033',
      hevc: 'hvc1.2.4.L150.B0',
      av1: 'av01.0.12M.10',
      vp9: 'vp09.00.50.08',
    },
  },
  {
    width: 1920,
    height: 1080,
    codecs: {
      h264: 'avc1.640028',
      hevc: 'hvc1.2.4.L120.B0',
      av1: 'av01.0.08M.10',
      vp9: 'vp09.00.40.08',
    },
  },
  {
    width: 1280,
    height: 720,
    codecs: {
      h264: 'avc1.64001f',
      hevc: 'hvc1.2.4.L93.B0',
      av1: 'av01.0.05M.10',
      vp9: 'vp09.00.31.08',
    },
  },
]

// Dolby Vision profile 5 as the playlists name it. It has no HDR10 or standard-range base to
// fall back on, so the TV must decode it itself.
export const DOLBY_VISION_PROBE = 'dvh1.05.06'

// Content type Google's library plays as HLS.
export const HLS_CONTENT_TYPE = 'application/x-mpegurl'

// Player events the debug overlay lists once it is on.
export const DEBUG_EVENT_CATEGORY = 'cast.framework.events.category.CORE'

// Tag on this page's own lines in the debug overlay.
export const DEBUG_LOG_TAG = 'LumaVault'

// The role Google's library gives a subtitle track that only translates foreign lines.
export const FORCED_SUBTITLE_ROLE = 'forced_subtitle'
// The playlist names such a track with this word among its qualifiers, as in English (Forced).
export const FORCED_NAME = /\bForced\b/

// How subtitles look on the TV: larger than Google's default, white on a dark band with a shadow,
// as the browser draws them, so they read from across a room. Colors are RGBA.
export const CAPTION_STYLE: TextTrackStyle = {
  fontScale: 1.25,
  fontGenericFamily: 'SANS_SERIF',
  foregroundColor: '#FFFFFFFF',
  backgroundColor: '#000000BF',
  edgeType: 'DROP_SHADOW',
  edgeColor: '#000000FF',
}

// How often the receiver saves the position of a playing title, the same rhythm as a browser.
export const PROGRESS_POST_INTERVAL_MS = 10_000

// What the server answers on a progress link that cannot work again: expired, changed, or for a
// title or viewer that is gone. Any other failure may pass.
export const PROGRESS_LINK_DEAD_STATUSES = [401, 403, 404]

// A progress link is a web address. Anything else a sender hands over is not posted to.
export const PROGRESS_LINK_PATTERN = /^https?:\/\//

// The most text of an error's details that is sent to a sender. Google's library gives an
// object of any size, and a Cast message has a size limit. Long enough that a signed link at
// the front of the details does not push the player's own code out.
export const ERROR_DETAIL_MAX_LENGTH = 2000

// The same error reported again within this time is sent to senders once. Later it is sent
// again, so a sender that only counts recent errors still hears of one the player keeps hitting.
export const ERROR_REPEAT_AFTER_MS = 5_000
