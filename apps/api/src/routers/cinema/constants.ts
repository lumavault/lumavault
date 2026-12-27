import { DOWNLOAD_PLAYLIST_TTL_SECONDS } from '#/auth/constants.js'

import type { PlayerProfile } from './hls-ladder.js'

// Row and hero limits and shelf titles for the Cinema home screen.
export const HOME_HERO_LIMIT = 5
export const HOME_ROW_LIMIT = 20
// Because you watched and genre shelves show only with at least this many titles.
export const HOME_MIN_SHELF_TITLES = 5
export const HOME_BECAUSE_YOU_WATCHED_SHELVES = 2
export const HOME_GENRE_SHELVES = 5
// Most recently watched titles looked at as Because you watched seeds.
export const HOME_SEED_LIMIT = 10
// Playback position at which an unfinished title counts as watched.
export const HOME_WATCHED_POSITION_MS = 10n * 60n * 1000n
// A later Because you watched shelf is skipped when more than this many of its opening
// titles are also in an earlier shelf's opening.
export const HOME_OPENING_TITLES = 5
export const HOME_OPENING_MAX_OVERLAP = 2
export const HOME_SHELF_TITLES = {
  continueWatching: 'Continue Watching',
  myList: 'My List',
  recentlyAdded: 'Recently Added',
  becauseYouWatched: (title: string) => `Because you watched ${title}`,
} as const

// Playback position ratio at or above which a title counts as finished.
export const FINISH_THRESHOLD_PERCENT = 95n
export const PERCENT_SCALE = 100n

// Art links are signed as of the start of this window, so an image keeps one URL for the
// window and its read ticket always has at least five of its six hours left.
export const ART_URL_WINDOW_MS = 60 * 60 * 1000

// Fixed TMDB size tier per catalog image slot served by the image proxy. Clients cannot pick one.
export const CATALOG_IMAGE_SIZES = {
  poster: 'w500',
  backdrop: 'w1280',
  still: 'w300',
  photo: 'w185',
} as const

// Largest single image the proxy will fetch and hold.
export const CATALOG_IMAGE_MAX_BYTES = 5 * 1024 * 1024

// In-memory proxy cache lifetime per image and total size across all cached images.
export const CATALOG_IMAGE_CACHE_TTL_MS = 24 * 60 * 60 * 1000
export const CATALOG_IMAGE_CACHE_MAX_BYTES = 100 * 1024 * 1024

// Proxied image links never change for a given TMDB path, so browsers may keep them for a week.
export const CATALOG_IMAGE_CACHE_CONTROL = 'public, max-age=604800, immutable'

// Prefix mixed into image link signatures so they can never be confused with Gateway tickets.
export const CATALOG_IMAGE_SIGNATURE_CONTEXT = 'lumavault-cinema-catalog-image'

// Query parameter carrying an image link's signature.
export const CATALOG_IMAGE_SIGNATURE_PARAM = 'sig'

// Most IDs one batch delete call accepts. The Portal splits larger selections to fit.
export const DELETE_BATCH_MAX_IDS = 500

// Limits for uploaded WebVTT subtitle tracks.
export const SUBTITLE_MAX_BYTES = 10 * 1024 * 1024
export const SUBTITLE_LABEL_MAX_LENGTH = 200
// A deleted subtitle track's object is released this long after the delete: the life of a
// 7-day download master, plus 5 minutes for a master read that raced the delete.
export const SUBTITLE_RELEASE_DELAY_MS =
  DOWNLOAD_PLAYLIST_TTL_SECONDS * 1000 + 5 * 60 * 1000

// HLS playlist MIME type and HMAC signing parameters.
export const HLS_MIME_TYPE = 'application/vnd.apple.mpegurl'
export const HLS_SIGNATURE_CONTEXT = 'lumavault-cinema-hls'
export const HLS_SIGNATURE_PARAM = 'sig'
export const HLS_EXPIRES_PARAM = 'exp'
// Holds what a master link lists, signed: a player's profile and quality cap, or one chosen video.
export const HLS_PLAYER_PARAM = 'player'
// Master BANDWIDTH for a variant whose fragment sizes are unknown.
export const HLS_DEFAULT_BANDWIDTH = 5_000_000
export const HLS_FALLBACK_SEGMENT_DURATION_SEC = 6
// Audio group IDs in a master playlist. The web player drops the surround group by this name.
export const HLS_AUDIO_GROUP = 'audio'
export const HLS_STEREO_AUDIO_GROUP = 'stereo'
export const HLS_SURROUND_AUDIO_GROUP = 'surround'
// Audio codec names, as PlaybackCapabilities spells them. A player that lists either gets the
// surround group, and any other player only the AAC one.
export const SURROUND_AUDIO_CODECS: readonly string[] = ['eac3', 'ac3']
// AAC fallbacks are stereo for stereo sources and 5.1 for surround.
export const HLS_MAX_FALLBACK_CHANNELS = 6
// CHANNELS for Dolby Atmos in E-AC-3: 16 objects with joint object coding, as Apple's HLS spec names it.
export const HLS_ATMOS_CHANNELS = '16/JOC'
// Subtitle group ID in a master playlist, the same as the Play now relay's.
export const HLS_SUBTITLE_GROUP = 'subs'
// CHARACTERISTICS of an SDH or CC track, so the system's caption setting can prefer it.
export const HLS_SDH_CHARACTERISTICS =
  'public.accessibility.transcribes-spoken-dialog,public.accessibility.describes-music-and-sound'

// What an Apple TV plays when a browser hands it a playlist over AirPlay. No Apple TV decodes AV1.
export const AIRPLAY_PLAYER: PlayerProfile = {
  videoCodecs: ['h264', 'hevc'],
  hdr: true,
  dolbyVision: true,
  surround: true,
}

// A signed link that saves one viewer's watch progress on one title, for a player with no login.
// Its own context keeps a playlist signature from ever verifying as a progress signature.
export const PROGRESS_LINK_SIGNATURE_CONTEXT = 'lumavault-cinema-progress'
// Holds the viewer the link saves progress for, signed.
export const PROGRESS_LINK_VIEWER_PARAM = 'viewer'
// Largest body the link accepts. A report is two numbers.
export const PROGRESS_LINK_MAX_BODY_BYTES = 1024

// Byte-range bounds for parsing fMP4 init and fragment boxes from Storage Gateway objects.
export const HLS_BOX_HEADER_PROBE_BYTES = 16
export const HLS_INLINE_PARSE_MAX_BYTES = 256 * 1024
export const HLS_MAX_MOOV_BYTES = 16 * 1024 * 1024
export const HLS_MAX_MOOF_BYTES = 4 * 1024 * 1024

// Characters of the filter hash a title list page token carries.
export const TITLE_LIST_FINGERPRINT_LENGTH = 16
// Outside titles one My List page reads at once, so a page of them does not trip TMDB's rate limit.
export const MY_LIST_OUTSIDE_READS_AT_ONCE = 8

// Cinema search: shorter queries return nothing, and at most this many library titles that
// TMDB's page did not return follow it.
export const SEARCH_MIN_QUERY_LENGTH = 2
export const SEARCH_LIBRARY_EXTRAS = 30
// People read to tell whether exactly one credited person matches a search.
export const SEARCH_PERSON_PROBE = 2
