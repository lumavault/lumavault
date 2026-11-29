// How often the background matcher sweeps for unmatched media files.
export const MATCH_INTERVAL_MS = 30_000

// Unmatched media files fetched per keyset page during one sweep.
export const MATCH_BATCH_SIZE = 50

// Wait this long before re-querying TMDB for a file that previously had no confident hit.
export const UNCERTAIN_RETRY_MS = 15 * 60 * 1000

// Earliest valid release year accepted when extracting years from filenames.
export const MIN_RELEASE_YEAR = 1888

// Allow upcoming releases a couple of years ahead of the current UTC year.
export const MAX_YEAR_LOOKAHEAD = 2

// Require at least this many characters before relaxing leading articles on yearless titles.
export const MIN_ARTICLE_RELAXED_LENGTH = 4

export const VIDEO_EXT_RE = /\.(mp4|mov|m4v|mkv|avi|webm)$/i
export const MULTI_EPISODE_RE =
  /(?:^|[\s._\-\[(])s\d{1,2}[\s._-]*e\d{1,3}(?:[\s._-]*e\d{1,3}|-\d{1,3})(?=$|[\s._\-\])])/i
export const EPISODE_PATTERNS = [
  /(?:^|[\s._\-\[(])s(\d{1,2})[\s._-]*e(\d{1,3})(?=$|[\s._\-\])])/i,
  /(?:^|[\s._\-\[(])season[\s._-]*(\d{1,2})[\s._-]*episode[\s._-]*(\d{1,3})(?=$|[\s._\-\])])/i,
  /(?:^|[\s._\-\[(])(\d{1,2})x(\d{2,3})(?=$|[\s._\-\])])/i,
] as const
export const BRACKETED_YEAR_RE = /[\(\[](\d{4})[\)\]]/g
export const BARE_YEAR_RE = /(?:^|[\s._-])(\d{4})(?=$|[\s._\-\)\]])/g
export const RELEASE_TAG_RE =
  /(?:^|[\s._\-\[(])(?:2160p|1080p|720p|480p|3840x2160|1920x1080|1280x720|4k|uhd|hdr10\+?|hdr|bluray|blu-ray|bdrip|brrip|web-dl|webdl|webrip|hdtv|dvdrip|remux|x264|x265|h\.?264|h\.?265|hevc|av1|aac|ac3|eac3|ddp5(?:\.1)?|dts|atmos|truehd|10bit|proper|repack|imax)(?=$|[\s._\-\])])/i
