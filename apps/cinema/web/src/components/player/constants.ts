import {
  NoPlayableSourceReason,
  QualityTier,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { ReceiverAbilities } from '#/receiver/messages'

// How often a playing video saves its position.
export const PROGRESS_REPORT_INTERVAL_MS = 10_000

// Codec and container names sent in PlaybackCapabilities, each with the MIME type probed to
// detect it. HEVC and AV1 are probed as 4K 10-bit, the most demanding video in the library.
export const VIDEO_CODEC_PROBES: Record<string, string> = {
  h264: 'video/mp4; codecs="avc1.640028"',
  hevc: 'video/mp4; codecs="hvc1.2.4.L153.B0"',
  av1: 'video/mp4; codecs="av01.0.13M.10"',
  vp9: 'video/mp4; codecs="vp09.00.40.08"',
}

// Dolby Vision profile 5, which has no HDR10 or standard-range base to fall back on.
export const DOLBY_VISION_PROBE = 'video/mp4; codecs="dvh1.05.06"'

// Matches while the browser is on a screen that shows HDR.
export const HDR_SCREEN_QUERY = '(dynamic-range: high)'

export const AUDIO_CODEC_PROBES: Record<string, string> = {
  aac: 'audio/mp4; codecs="mp4a.40.2"',
  opus: 'audio/mp4; codecs="opus"',
  ac3: 'audio/mp4; codecs="ac-3"',
  eac3: 'audio/mp4; codecs="ec-3"',
  flac: 'audio/mp4; codecs="flac"',
}

// MIME type a browser with built-in HLS support, such as Safari, reports it can play.
export const HLS_MIME_TYPE = 'application/vnd.apple.mpegurl'

// The API's audio group IDs. A master with a fallback offers each track in both groups.
export const HLS_STEREO_AUDIO_GROUP = 'stereo'
export const HLS_SURROUND_AUDIO_GROUP = 'surround'

// Fatal hls.js error details meaning the browser cannot decode the title's codecs.
export const HLS_CODEC_ERRORS: ReadonlySet<string> = new Set([
  'manifestIncompatibleCodecsError',
  'bufferAddCodecError',
  'bufferIncompatibleCodecsError',
])

// MediaError codes meaning the browser cannot decode the file, rather than failing to fetch it.
export const MEDIA_ERR_DECODE = 3
export const MEDIA_ERR_SRC_NOT_SUPPORTED = 4

// While a relay stream waits for data, how often the player asks whether it is still preparing.
export const RELAY_WAIT_CHECK_INTERVAL_MS = 5_000

// Controls fade out after this long without pointer movement while playing.
export const CONTROLS_HIDE_DELAY_MS = 3_000

export const SEEK_STEP_SECONDS = 10
export const VOLUME_STEP = 0.1
export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2]

// The next episode card appears this close to the end and plays it after the countdown.
export const NEXT_EPISODE_PROMPT_SECONDS = 30
export const NEXT_EPISODE_COUNTDOWN_SECONDS = 10

// Phones and tablets, where the browser's own video controls replace the custom ones.
export const TOUCH_ONLY_QUERY = '(hover: none) and (pointer: coarse)'

// Browser-local storage key for the viewer's subtitle language and toggle state.
export const SUBTITLE_PREF_STORAGE_KEY = 'lumavault.cinema.subtitles'

// Browser-local storage key for the highest quality to play, kept across titles.
export const QUALITY_CAP_STORAGE_KEY = 'lumavault.cinema.quality'

// The quality menu's choices. Unspecified sends no cap.
export const QUALITY_TIER_LABELS: Record<QualityTier, string> = {
  [QualityTier.QUALITY_TIER_UNSPECIFIED]: 'Auto',
  [QualityTier.QUALITY_TIER_4K]: '4K',
  [QualityTier.QUALITY_TIER_1080P]: '1080p',
  [QualityTier.QUALITY_TIER_720P]: '720p',
  [QualityTier.QUALITY_TIER_480P]: '480p',
}

// Where each tier above 480p starts, highest first. Same rule as TIER_MIN_SIZE in the API, so the
// size on screen gets the name the menu lists it under.
export const QUALITY_TIER_MIN_SIZES = [
  { tier: QualityTier.QUALITY_TIER_4K, width: 3200, height: 1800 },
  { tier: QualityTier.QUALITY_TIER_1080P, width: 1600, height: 900 },
  { tier: QualityTier.QUALITY_TIER_720P, width: 1100, height: 650 },
]

// Base language whose tracks the subtitle picker lists before Show more.
export const SUBTITLE_SHORT_LIST_LANGUAGE = 'en'

// LocalStorage key for the audio language each movie or series was switched to, by title.
export const AUDIO_LANGUAGE_STORAGE_KEY =
  'lumavault:cinema:title-audio-languages'

// Most titles whose audio choice is remembered; older choices are dropped first.
export const MAX_TITLE_AUDIO_CHOICES = 200

// Audio language used when neither the viewer's pick nor the original language is available.
export const DEFAULT_AUDIO_FALLBACK_LANGUAGE = 'en'

// Play now viewing reports: a stall shorter than this is not noticed, so it is not a buffering spell.
export const MIN_BUFFERING_SPELL_MS = 250
// Queued buffering spells are sent once this many pile up, or this long after the oldest one.
export const PLAY_NOW_REPORT_BATCH_SIZE = 5
export const PLAY_NOW_REPORT_DELAY_MS = 30_000

// Subtitle language turned on when the audio is not English and the viewer never picked one.
export const FOREIGN_AUDIO_SUBTITLE_LANGUAGE = 'en'

// While playing, how often the player asks whether the title's stored file changed.
export const FILE_CHECK_INTERVAL_MS = 60_000

// How long a notice about the quality stays up, such as "Quality upgraded".
export const QUALITY_NOTICE_MS = 5_000

// Subtitle tracks from a relay HLS playlist get this id prefix and their playlist position.
export const HLS_SUBTITLE_TRACK_ID_PREFIX = 'hls-'

// What the player says when the server has nothing to play, by the reason it gives.
export const NO_PLAYABLE_SOURCE_MESSAGES: Record<
  NoPlayableSourceReason,
  string
> = {
  [NoPlayableSourceReason.UNSPECIFIED]:
    "This title isn't available to play yet.",
  [NoPlayableSourceReason.NO_FILE]: "This title isn't available to play yet.",
  [NoPlayableSourceReason.NOT_CONVERTED]: 'This title is still being prepared.',
  [NoPlayableSourceReason.NO_AUDIO]:
    "This copy has no sound and can't be played.",
  [NoPlayableSourceReason.APPLE_DEVICES_ONLY]:
    'This title plays only in the Cinema app on Apple devices.',
}

// Google's Web Sender library with its Cast framework, as Google's integration guide gives it.
export const CAST_SENDER_SCRIPT_URL =
  'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1'

// A page address with this query parameter asks the TV for its debug overlay on connect.
export const CAST_DEBUG_PARAM = 'castDebug'

// A receiver that has only just started may miss a message, so one that needs an answer is sent
// again this often until the answer comes.
export const CAST_ASK_INTERVAL_MS = 1_000
// How many times in all the TV is asked what it plays. The viewer waits on the answer.
export const CAST_ABILITIES_ASKS = 5
// How many times in all the TV is asked for its debug overlay. Nothing waits on it, so it is
// asked for longer.
export const CAST_DEBUG_ASKS = 10

// Starts every line this page writes to the browser console about a cast.
export const CAST_LOG_TAG = '[cast]'

// One toast for a title the TV cannot play, so a code that arrives after it is added to it.
export const CAST_FAILURE_TOAST_ID = 'cast-failure'

// Error codes heard this long before a failure are shown with it.
export const CAST_FAILURE_WINDOW_MS = 10_000
// The TV's code and the page's word that a title failed travel apart, so a code heard this soon
// after a failure is added to its message. Kept short, so a later load of the title by another
// page does not bring the message back.
export const CAST_FAILURE_LATE_MS = 2_000

// Google's code for a load that another load took the place of, which every quality change
// causes. It says nothing of why a title failed.
export const CAST_LOAD_INTERRUPTED_CODE = 904
// Google's severity for an error the player goes on to recover from.
export const CAST_RECOVERABLE_SEVERITY = 1

// What a TV that never answers is taken to play: H.264 up to 1080p, which every Chromecast decodes.
export const CAST_FALLBACK_ABILITIES: ReceiverAbilities = {
  videoCodecs: ['h264'],
  hdr: false,
  dolbyVision: false,
  maxWidth: 1920,
  maxHeight: 1080,
}

// A playing TV is heard from every second, and Chrome lets a tab left in the background hear
// once a minute. A last word older than this means the page itself was asleep, as on a laptop
// with its lid closed, and the TV has moved on since.
export const CAST_ASLEEP_AFTER_MS = 120_000

// Audio codecs asked for on a TV's behalf. Naming a Dolby codec would list the surround group,
// which a Chromecast only passes through.
export const CAST_AUDIO_CODECS = ['aac']
