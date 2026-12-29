// Reads quality, release, and language hints from the free text add-ons put in stream names.
import { FLAG_LANGUAGES, WORD_LANGUAGES } from './constants.js'
import type {
  AddonAudioCodec,
  AddonContainer,
  AddonEpisodeTitles,
  AddonHdr,
  AddonPackScope,
  AddonReleaseType,
  AddonResolution,
  AddonVideoCodec,
} from './types.js'

// Highest first, so a name listing two counts keeps the larger one.
const PIXEL_RESOLUTIONS: ReadonlyArray<readonly [RegExp, AddonResolution]> = [
  [/\b4320p\b/i, '4320p'],
  [/\b2160p\b/i, '2160p'],
  [/\b1440p\b/i, '1440p'],
  [/\b1080[pi]\b/i, '1080p'],
  [/\b720p\b/i, '720p'],
  [/\b576[pi]\b/i, '576p'],
  [/\b540p\b/i, '540p'],
  [/\b480[pi]\b/i, '480p'],
  [/\b400p\b/i, '400p'],
  [/\b360p\b/i, '360p'],
]

// Only used when no pixel count is given, since names such as "1080p UHD" are common.
const WORD_RESOLUTIONS: ReadonlyArray<readonly [RegExp, AddonResolution]> = [
  [/\b8k\b/i, '4320p'],
  [/\b(?:4k|uhd)\b/i, '2160p'],
]

// Pre-release copies come first so they win over any other source word in the name.
const RELEASE_TYPES: ReadonlyArray<readonly [RegExp, AddonReleaseType]> = [
  [/\b(?:hd-?|hq-?)?cam(?:-?rip)?\b/i, 'cam'],
  [/\b(?:telesync|pdvd|(?:hd-?)?ts(?:-?rip)?)\b/i, 'telesync'],
  [/\b(?:telecine|(?:hd-?)?tc(?:-?rip)?)\b/i, 'telecine'],
  [/\b(?:dvd|bd|web|hd)?-?scr(?:eener)?\b/i, 'screener'],
  [/\b(?:bd-?)?remux\b/i, 'remux'],
  [/\b(?:blu-?ray|bd-?rip|br-?rip|bdmv|bd(?:25|50))\b/i, 'bluray'],
  [/\bweb(?:[ .-]?(?:dl|rip))?\b/i, 'web'],
  [/\b(?:hdtv|pdtv|sdtv|tv-?rip|dsr(?:ip)?)\b/i, 'hdtv'],
  [/\bdvd(?:-?rip|r|5|9)?\b/i, 'dvd'],
]

const PRE_RELEASE_TYPES: ReadonlySet<AddonReleaseType> = new Set([
  'cam',
  'telesync',
  'telecine',
  'screener',
])

// Codec words often touch other text, as in HEVC10bit, x 265, or AVC_, so these check only
// that no letter sits beside the word. Codecs a browser cannot play come first, so a name
// that mentions two is never read as playable.
const CODEC_PATTERNS: ReadonlyArray<readonly [RegExp, AddonVideoCodec]> = [
  [/(?<![a-z])(?:hevc(?![a-z])|[xh][ ._]?265(?!\d))/i, 'hevc'],
  [/(?<![a-z])xvid(?![a-z])/i, 'xvid'],
  [/(?<![a-z])divx(?![a-z])/i, 'divx'],
  [/(?<![a-z])av1(?!\d)/i, 'av1'],
  [/(?<![a-z])(?:avc(?![a-z])|[xh][ ._]?264(?!\d))/i, 'h264'],
]

// AAC comes last so a name listing AAC beside another track is not read as browser-safe.
const AUDIO_PATTERNS: ReadonlyArray<readonly [RegExp, AddonAudioCodec]> = [
  [/(?<![a-z])true-?hd(?![a-z])/i, 'truehd'],
  [/(?<![a-z])dts(?![a-z])/i, 'dts'],
  [
    /(?<![a-z])(?:e-?ac-?3(?!\d)|ddp(?![a-z])|dd\+|dolby[ ._-]?digital[ ._-]?plus)/i,
    'eac3',
  ],
  [
    /(?<![a-z])(?:ac-?3(?!\d)|dd(?=[ ._]?[1-7][ ._]?[01](?!\d))|dolby[ ._-]?digital)/i,
    'ac3',
  ],
  [/(?<![a-z])flac(?![a-z])/i, 'flac'],
  [/(?<![a-z])opus(?![a-z])/i, 'opus'],
  [/(?<![a-z])mp3(?![a-z])/i, 'mp3'],
  [/(?<![a-z])aac(?![a-z])/i, 'aac'],
]

// A line that ends in a video file extension names the file itself.
const CONTAINER_PATTERNS: ReadonlyArray<readonly [RegExp, AddonContainer]> = [
  [/\.(?:mp4|m4v)\s*$/im, 'mp4'],
  [/\.mkv\s*$/im, 'mkv'],
  [/\.webm\s*$/im, 'webm'],
  [/\.avi\s*$/im, 'avi'],
  [/\.m2?ts\s*$/im, 'ts'],
]

const HDR_PATTERNS: ReadonlyArray<readonly [RegExp, AddonHdr]> = [
  [/\b(?:dolby[ ._-]?vision|dovi|dv)\b/i, 'dolby_vision'],
  [/\bhdr10(?:\+|plus)/i, 'hdr10plus'],
  [/\bhdr10\b/i, 'hdr10'],
  [/\bhdr\b/i, 'hdr'],
]

const UPSCALED_RE = /\bupscal(?:e|ed|ing)\b/i
// Some upscales say only AI, as in "2160p BluRay AI AV1". It counts only after the resolution
// on the same line, so titles such as "AI Artificial Intelligence 2001 1080p" pass, and not
// for AI-made subtitles or dubs.
const AI_UPSCALED_RE =
  /\b(?:\d{3,4}p|[48]k|uhd)\b.*\bai\b(?![ ._-]*(?:sub|dub))/i
const THREE_D_RE = /\b(?:3d|h-?sbs|sbs|h-?ou|half[ .-]?(?:sbs|ou))\b/i

// Site names such as "www.UHD-Movies.org" or "wolfmax4k.com" say nothing about the file.
const SITE_RE =
  /\b(?:www\.)?[a-z0-9-]+\.(?:com|net|org|info|xyz|to|mx|wf|cc|io|tv|pw|club|site|top|lol)\b/gi
const FILE_EXTENSION_RE = /\.[a-z0-9]{2,4}$/i
const BRACKETED_RE = /\[[^\]]*\]/g
const FLAG_RE = /\p{Regional_Indicator}{2}/gu
const REGIONAL_INDICATOR_A = 0x1f1e6
const MULTI_AUDIO_RE = /\b(?:multi(?! subs?\b)|dual audio|dualaudio)\b/
const LEADING_ARTICLES: ReadonlySet<string> = new Set(['the', 'a', 'an'])

// Words that may follow a title in a release name: a year, a pixel count, an episode or
// season marker, a bare episode number of two or more digits, or a release word. A single
// digit is left out so Toy Story 2 does not match a request for Toy Story.
const AFTER_TITLE_RE =
  /^(?:(?:19|20)\d{2}|\d{3,4}[pi]|[48]k|uhd|s\d{1,2}(?:e\d{1,4})?|e\d{1,4}|ep\d{1,4}|\d{2,4}|seasons?|complete|extended|unrated|remastered|proper|repack|imax|bluray|web|webrip|webdl|hdtv|dvdrip|hdrip|brrip|bdrip|remux|cam|hdcam|ts|hdts|tc|telesync|telecine|dvdscr|multi|dual)$/

const YEAR_RE = /^(?:19|20)\d{2}$/
const VIDEO_EXTENSION_RE = /\.(?:mkv|mp4|m4v|avi|webm|m2?ts|mov|wmv)$/i

// Multi-season ranges such as S01-S05, S01-05, S01E01-S05E16, or Seasons 1-5.
const MULTI_SEASON_S_RE =
  /\bS(\d{1,2})(?:E\d{1,4})?\s*(?:-|~|to|&|\+)\s*S?(\d{1,2})(?:E\d{1,4})?\b/i
const STANDALONE_SEASON_S_RE = /\bS(\d{1,2})(?![ ._-]?E\d)\b/gi
const MULTI_SEASON_WORD_RE =
  /\bSeasons?[ ._-]?(\d{1,2})\s*(?:-|~|to|&|\+|,)\s*(?:Season[ ._-]?)?(\d{1,2})\b/i
const COMPLETE_SERIES_RE =
  /\b(?:complete[ ._-]+series|full[ ._-]+series|all[ ._-]+seasons|series[ ._-]+complete)\b/i
const YEAR_RANGE_RE = /\b(?:19|20)\d{2}\s*[-~]\s*(?:19|20)\d{2}\b/

// Episode ranges such as S01E01-E10, S01E01-10, Ep 01-12, or (01-28).
const SEASON_EPISODE_RANGE_RE =
  /\bS\d{1,2}[ ._-]?E(\d{1,4})\s*(?:-|~|to)\s*E?(\d{1,4})\b/i
const EPISODE_WORD_RANGE_RE =
  /\b(?:episodes?|ep|e)[ ._-]?(\d{1,4})\s*(?:-|~|to)\s*(?:ep|e)?[ ._-]?(\d{1,4})\b/i
const BARE_EPISODE_RANGE_RE =
  /(?<![\d-])(?:^|[\s([._])(\d{2,4})\s*(?:-|~)\s*(\d{2,4})(?=$|[\s)\]._])(?!-\d)/g
const BATCH_RE = /\bbatch\b/i

// Single-episode markers: S01E02, 1x02, Episode 2, or anime " - 01 ".
const SINGLE_EPISODE_PATTERNS: readonly RegExp[] = [
  /\bS\d{1,2}[ ._-]?E\d{1,4}\b/i,
  /\b\d{1,2}x\d{1,3}\b/i,
  /\b(?:episode|ep)[ ._-]?\d{1,4}\b/i,
  /\s-\s\d{2,4}(?:v\d)?(?:\s|\[|\(|\.[a-z0-9]{2,4}$|$)/i,
]
const LEADING_EPISODE_NUMBER_RE = /^(?:e|ep)?[ ._-]?\d{2,3}(?:\s*[-._ ]|$)/i
// The markers a file's own episode title can follow: S01E02 or 1x02 anywhere, else a leading
// episode number. Two episodes in one file (S01E01E02) match neither.
const TITLED_EPISODE_MARKER_PATTERNS: readonly RegExp[] = [
  /\bS\d{1,2}[ ._-]?E\d{1,4}\b|\b\d{1,2}x\d{1,3}\b/i,
  /^(?:e|ep)?[ ._-]?\d{2,3}(?=\s*[-._ ])/i,
]
const SINGLE_SEASON_PATTERNS: readonly RegExp[] = [
  /\bS\d{1,2}\b/i,
  /\bSeason[ ._-]?\d{1,2}\b/i,
  /\bComplete[ ._-]?Season\b/i,
]

// Release indicators required before a trailing -GROUP tag so hyphenated titles like
// "Spider-Man" or "01 - Pilot" are never read as a release group.
const RELEASE_INDICATOR_RE =
  /\b(?:(?:19|20)\d{2}|\d{3,4}[pi]|[48]k|uhd|s\d{1,2}(?:e\d{1,4})?|\d{1,2}x\d{1,3}|blu-?ray|bd-?rip|br-?rip|remux|web(?:[ ._-]?(?:dl|rip))?|hdtv|pdtv|sdtv|tv-?rip|dvd(?:-?rip|scr)?|hd-?rip|hd-?cam|cam(?:-?rip)?|hd-?ts|telesync|hd-?tc|telecine|x264|x265|h[ ._-]?264|h[ ._-]?265|hevc|avc|av1|xvid|divx|aac|ac-?3|e-?ac-?3|ddp?|dts|true-?hd|flac|opus|mp3|hdr10?(?:\+|plus)?|dovi|dv|10bit|8bit|proper|repack)\b/i
const INLINE_METADATA_RE =
  /(?:\s*[\u{1F464}\u{1F4BE}\u{2699}]|\s+seed(?:er)?s?\s*[:=]?\s*\d+).*$/u
const TRAILING_BRACKETS_RE = /(?:\s*(?:\[[^\]]*\]|\([^)]*\)))+$/
const TRAILING_GROUP_RE = /^(.*?)(?:\s*-\s*)([A-Za-z0-9]{2,32})$/
const LEADING_GROUP_RE = /^\[([A-Za-z0-9][A-Za-z0-9._-]{1,31})\]/
const EPISODE_OR_VERSION_TOKEN_RE =
  /^(?:s\d{1,2}(?:e\d{1,4})?|e\d{1,4}|ep\d{1,4}|v\d+)$/i
const NON_GROUP_TOKENS: ReadonlySet<string> = new Set([
  'dl',
  'rip',
  'ray',
  'bluray',
  'bdrip',
  'brrip',
  'web',
  'webdl',
  'webrip',
  'hdtv',
  'pdtv',
  'sdtv',
  'tvrip',
  'dvd',
  'dvdrip',
  'hdrip',
  'remux',
  'cam',
  'hdcam',
  'ts',
  'hdts',
  'tc',
  'hdtc',
  'scr',
  'screener',
  'dvdscr',
  'telesync',
  'telecine',
  'repack',
  'proper',
  'real',
  'rerip',
  'internal',
  'extended',
  'unrated',
  'remastered',
  'directors',
  'cut',
  'theatrical',
  'imax',
  'complete',
  'batch',
  'multi',
  'dual',
  'dub',
  'dubbed',
  'sub',
  'subs',
  'subbed',
  'raw',
  'raws',
  '4320p',
  '2160p',
  '1440p',
  '1080p',
  '1080i',
  '720p',
  '576p',
  '576i',
  '540p',
  '480p',
  '480i',
  '400p',
  '360p',
  '4k',
  '8k',
  'uhd',
  'hd',
  'fhd',
  'qhd',
  'sd',
  'x264',
  'x265',
  'h264',
  'h265',
  'hevc',
  'avc',
  'av1',
  'xvid',
  'divx',
  'mpeg2',
  'vc1',
  'vp9',
  '10bit',
  '8bit',
  '12bit',
  'hdr',
  'hdr10',
  'hdr10plus',
  'dv',
  'dovi',
  'sdr',
  'hlg',
  '3d',
  'sbs',
  'hsbs',
  'ou',
  'hou',
  'aac',
  'ac3',
  'eac3',
  'dd',
  'ddp',
  'dts',
  'dtshd',
  'truehd',
  'atmos',
  'flac',
  'opus',
  'mp3',
  'lpcm',
  'pcm',
  'ma',
  'es',
  'plus',
  'bit',
])

const SIZE_RE = /(\d+(?:[.,]\d+)?)\s*(TB|TiB|GB|GiB|MB|MiB)\b/i
const SIZE_UNITS: Record<string, number> = {
  mb: 1024 ** 2,
  mib: 1024 ** 2,
  gb: 1024 ** 3,
  gib: 1024 ** 3,
  tb: 1024 ** 4,
  tib: 1024 ** 4,
}
const SEEDERS_PATTERNS: readonly RegExp[] = [
  /\u{1F464}\s*(\d+)/u,
  /\bseed(?:er)?s?\s*[:=]?\s*(\d+)/i,
]

/** Stream text with site names and the file extension removed, for quality words. */
export function hintText(label: string, filename: string | null): string {
  const file = filename?.replace(FILE_EXTENSION_RE, '') ?? ''
  return [label, file].join('\n').replace(SITE_RE, ' ')
}

/** Release type from words such as CAM, TeleSync, WEB-DL, or BluRay. */
export function parseReleaseType(text: string): AddonReleaseType | null {
  return firstMatch(RELEASE_TYPES, text)
}

/** True for cam, TeleSync, TeleCine, and screener copies, which are never HD. */
export function isPreRelease(type: AddonReleaseType | null): boolean {
  return type !== null && PRE_RELEASE_TYPES.has(type)
}

/** Resolution where an explicit pixel count beats the words UHD, 4K, or 8K. */
export function parseResolution(text: string): AddonResolution | null {
  return (
    firstMatch(PIXEL_RESOLUTIONS, text) ?? firstMatch(WORD_RESOLUTIONS, text)
  )
}

export function parseVideoCodec(text: string): AddonVideoCodec | null {
  return firstMatch(CODEC_PATTERNS, text)
}

export function parseAudioCodec(text: string): AddonAudioCodec | null {
  return firstMatch(AUDIO_PATTERNS, text)
}

/** Container from the file name, or else from a line of the stream text that names a file. */
export function parseContainer(
  label: string,
  filename: string | null,
): AddonContainer | null {
  return (
    firstMatch(CONTAINER_PATTERNS, filename ?? '') ??
    firstMatch(CONTAINER_PATTERNS, label)
  )
}

export function parseHdr(text: string): AddonHdr | null {
  return firstMatch(HDR_PATTERNS, text)
}

export function isUpscaled(text: string): boolean {
  return UPSCALED_RE.test(text) || AI_UPSCALED_RE.test(text)
}

export function is3d(text: string): boolean {
  return THREE_D_RE.test(text)
}

/**
 * Spoken languages (ISO 639-1) from country flags and language words, in order of first
 * appearance. Words that belong to the title itself, such as Italian in The Italian Job,
 * are ignored.
 */
export function parseLanguages(text: string, title: string): string[] {
  const languages = new Set<string>()
  for (const [flag] of text.matchAll(FLAG_RE)) {
    const country = [...flag]
      .map((c) =>
        String.fromCharCode(
          65 + (c.codePointAt(0) ?? 0) - REGIONAL_INDICATOR_A,
        ),
      )
      .join('')
    const language = FLAG_LANGUAGES[country]
    if (language) {
      languages.add(language)
    }
  }
  for (const word of withoutTitle(words(text), titleWords(title))) {
    const language = WORD_LANGUAGES[word]
    if (language) {
      languages.add(language)
    }
  }
  return [...languages]
}

/** True for Multi Audio, MULTi, and Dual Audio releases, but not multi-subtitle ones. */
export function isMultiAudio(text: string): boolean {
  return MULTI_AUDIO_RE.test(words(text).join(' '))
}

/**
 * True when any line names the requested title followed by a year, episode, quality word,
 * or nothing. So "The.Matrix.Reloaded.2003" does not match a request for The Matrix. With a
 * movie's release year, a different year after the title is refused too, so "F1.2026.Miami"
 * does not match the 2025 film F1. For season or series pack paths whose file basename omits
 * the series name (such as Show.Name.S01.1080p/01 - Pilot.mkv), parent folders are checked too.
 */
export function matchesTitle(
  lines: string[],
  title: string,
  year: number | null = null,
): boolean {
  const wanted = titleWords(title)
  if (wanted.length === 0) {
    return true
  }
  return lines.some((line) => {
    const segments = line.split('/')
    const base = segments[segments.length - 1] ?? line
    if (matchesSegment(base, wanted, year)) {
      return true
    }
    if (segments.length <= 1) {
      return false
    }
    const parents = segments.slice(0, -1)
    const isPackPath =
      hasEpisodeMarker(base) || parents.some((parent) => hasPackMarker(parent))
    return (
      isPackPath &&
      parents.some((parent) => matchesSegment(parent, wanted, year))
    )
  })
}

/**
 * True when a line names another episode of the season right after its episode marker, and no
 * line names the wanted one there. A release numbered in disc order keeps each file's real
 * title beside a number that points at a different episode, so the title tells them apart.
 * Files without a title, or with a translated one, say nothing either way.
 */
export function namesOtherEpisode(
  lines: string[],
  titles: AddonEpisodeTitles,
): boolean {
  const wanted = titleWords(titles.wanted)
  const startsWith = (all: string[], title: string[]) =>
    title.length > 0 && title.every((word, i) => all[i] === word)
  // A title that opens the wanted one cannot tell them apart, and a lone release word such as
  // Proper or a year often follows the marker of an untitled file.
  const others = titles.others
    .map(titleWords)
    .filter(
      (other) =>
        !startsWith(wanted, other) &&
        !(other.length === 1 && AFTER_TITLE_RE.test(other[0] ?? '')),
    )
  const afterMarkers = lines.flatMap((line) => {
    const after = wordsAfterEpisodeMarker(line)
    return after ? [after] : []
  })
  if (afterMarkers.some((after) => startsWith(after, wanted))) {
    return false
  }
  return afterMarkers.some((after) =>
    others.some((other) => startsWith(after, other)),
  )
}

/** What follows the episode marker in a file name, read against the titles of a season. */
export type MarkerTitle =
  // The titles, by index, that the words start with, keeping only the longest. Several when
  // episodes share a title. wordCount is how many words of the name the title accounts for,
  // counting a leading article only when the name has one.
  | { kind: 'title'; indexes: number[]; wordCount: number }
  // No title: nothing follows the marker, or a release word such as 1080p.
  | { kind: 'none' }
  // Other words, such as a translated title, or a name with no single episode marker.
  | { kind: 'unknown' }

/**
 * Reads the words after the episode marker of a file name as one of the season's episode
 * titles. Every title counts here, a number or a single word too, so a caller can tell a file
 * with no title from one whose title it should not act on. A title counts only when the name
 * ends or goes on with a release word right after it.
 */
export function titleAfterEpisodeMarker(
  line: string,
  titles: string[],
): MarkerTitle {
  const all = allWordsAfterEpisodeMarker(line)
  if (!all) {
    return { kind: 'unknown' }
  }
  const after = withoutLeadingArticle(all)
  let wordCount = 0
  let indexes: number[] = []
  titles.forEach((title, index) => {
    const wanted = titleWords(title)
    // The title must end where the release words begin. More words after it mean some other
    // title, such as the second part of a two-part episode.
    const next = after[wanted.length]
    if (
      wanted.length === 0 ||
      wanted.length < wordCount ||
      !wanted.every((word, i) => after[i] === word) ||
      (next !== undefined && !AFTER_TITLE_RE.test(next))
    ) {
      return
    }
    indexes = wanted.length > wordCount ? [index] : [...indexes, index]
    wordCount = wanted.length
  })
  if (indexes.length > 0) {
    return {
      kind: 'title',
      indexes,
      wordCount: wordCount + all.length - after.length,
    }
  }
  // A bare number may open a title this season does not list in the same form, so only a
  // release word that is not one counts as no title.
  const first = after[0] ?? ''
  return after.length === 0 ||
    (AFTER_TITLE_RE.test(first) && !/^\d+$/.test(first))
    ? { kind: 'none' }
    : { kind: 'unknown' }
}

/**
 * Classifies a torrent stream as a single episode, season pack, or complete series pack
 * from its torrent title line and file index, without treating a single-episode folder
 * holding a sample clip as a pack.
 */
export function parsePackScope(
  torrentTitle: string,
  fileIndex: number | null,
  filename: string | null = null,
): AddonPackScope | null {
  const cleaned = torrentTitle.replace(SITE_RE, ' ').trim()
  if (!cleaned) {
    return filename && fileIndex === null && hasEpisodeMarker(filename)
      ? 'episode'
      : null
  }
  if (isSeriesPackTitle(cleaned)) {
    return 'series'
  }
  const epRange = episodeRangeSpan(cleaned)
  if (epRange !== null) {
    return epRange >= 2 ? 'season' : 'episode'
  }
  if (BATCH_RE.test(cleaned)) {
    return 'season'
  }
  if (hasSingleEpisodeMarker(cleaned)) {
    return 'episode'
  }
  if (SINGLE_SEASON_PATTERNS.some((re) => re.test(cleaned))) {
    return 'season'
  }
  if (fileIndex !== null && filename && hasEpisodeMarker(filename)) {
    return 'season'
  }
  return null
}

/**
 * Reads the release group from a trailing -GROUP tag or leading [Group] anime tag,
 * checking the torrent title first and falling back to the file path.
 */
export function parseReleaseGroup(
  torrentTitle: string,
  filename: string | null = null,
): string | null {
  const fromTitle = extractReleaseGroup(torrentTitle)
  if (fromTitle) {
    return fromTitle
  }
  if (!filename) {
    return null
  }
  const segments = filename.split('/').filter(Boolean)
  for (let i = segments.length - 1; i >= 0; i--) {
    const found = extractReleaseGroup(segments[i] ?? '')
    if (found) {
      return found
    }
  }
  return null
}

export function parseSize(text: string): number | null {
  const match = SIZE_RE.exec(text)
  if (!match?.[1] || !match[2]) {
    return null
  }
  const amount = Number(match[1].replace(',', '.'))
  const unit = SIZE_UNITS[match[2].toLowerCase()]
  if (!Number.isFinite(amount) || amount <= 0 || !unit) {
    return null
  }
  return Math.round(amount * unit)
}

export function parseSeeders(text: string): number | null {
  for (const re of SEEDERS_PATTERNS) {
    const match = re.exec(text)
    if (match?.[1]) {
      return Number(match[1])
    }
  }
  return null
}

// Lower-case words without accents or apostrophes, so "Amélie's" and "Amelies" compare equal.
function words(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
}

// Release names carry IMDb's year, the first showing anywhere. A festival premiere can put
// that a year before TMDB's release date, never after it.
function yearFits(word: string, year: number | null): boolean {
  if (year === null || !YEAR_RE.test(word)) {
    return true
  }
  const named = Number(word)
  return named === year || named === year - 1
}

function withoutLeadingArticle(all: string[]): string[] {
  return all.length > 1 && LEADING_ARTICLES.has(all[0] ?? '')
    ? all.slice(1)
    : all
}

function titleWords(title: string): string[] {
  return withoutLeadingArticle(words(title))
}

// The words after the episode marker in a line's file name, or null when it has no single
// marker. A file holding a range of episodes carries no one title.
function wordsAfterEpisodeMarker(line: string): string[] | null {
  const all = allWordsAfterEpisodeMarker(line)
  return all && withoutLeadingArticle(all)
}

// The same words with a leading article kept.
function allWordsAfterEpisodeMarker(line: string): string[] | null {
  const base = (line.split('/').pop() ?? line).replace(VIDEO_EXTENSION_RE, '')
  if (episodeRangeSpan(base) !== null) {
    return null
  }
  for (const re of TITLED_EPISODE_MARKER_PATTERNS) {
    const marker = re.exec(base)
    if (marker) {
      return words(base.slice(marker.index + marker[0].length))
    }
  }
  return null
}

function occurrences(haystack: string[], needle: string[]): number[] {
  const starts: number[] = []
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    if (needle.every((word, j) => haystack[i + j] === word)) {
      starts.push(i)
    }
  }
  return starts
}

function withoutTitle(all: string[], title: string[]): string[] {
  if (title.length === 0) {
    return all
  }
  const skip = new Set<number>()
  for (const start of occurrences(all, title)) {
    title.forEach((_, j) => skip.add(start + j))
  }
  return all.filter((_, i) => !skip.has(i))
}

function matchesSegment(
  segment: string,
  wanted: string[],
  year: number | null,
): boolean {
  const got = words(
    segment.replace(BRACKETED_RE, ' ').replace(FILE_EXTENSION_RE, ''),
  )
  for (const start of occurrences(got, wanted)) {
    const next = got[start + wanted.length]
    if (
      next === undefined ||
      (AFTER_TITLE_RE.test(next) && yearFits(next, year))
    ) {
      return true
    }
  }
  return false
}

function isSeriesPackTitle(text: string): boolean {
  if (COMPLETE_SERIES_RE.test(text)) {
    return true
  }
  const sRange = MULTI_SEASON_S_RE.exec(text)
  if (sRange?.[1] && sRange[2]) {
    const start = Number(sRange[1])
    const end = Number(sRange[2])
    if (end > start && end <= 60) {
      return true
    }
  }
  const wordRange = MULTI_SEASON_WORD_RE.exec(text)
  if (wordRange?.[1] && wordRange[2]) {
    const start = Number(wordRange[1])
    const end = Number(wordRange[2])
    if (end > start && end <= 60) {
      return true
    }
  }
  const seasons = new Set<number>()
  for (const match of text.matchAll(STANDALONE_SEASON_S_RE)) {
    if (match[1]) {
      seasons.add(Number(match[1]))
    }
  }
  if (seasons.size >= 2) {
    return true
  }
  return (
    /\bcomplete\b/i.test(text) &&
    YEAR_RANGE_RE.test(text) &&
    !SINGLE_SEASON_PATTERNS.some((re) => re.test(text))
  )
}

function episodeRangeSpan(text: string): number | null {
  for (const re of [SEASON_EPISODE_RANGE_RE, EPISODE_WORD_RANGE_RE]) {
    const match = re.exec(text)
    if (match?.[1] && match[2]) {
      const start = Number(match[1])
      const end = Number(match[2])
      if (end > start) {
        return end - start
      }
    }
  }
  for (const match of text.matchAll(BARE_EPISODE_RANGE_RE)) {
    const start = Number(match[1])
    const end = Number(match[2])
    const looksLikeYear = (n: number) => n >= 1900 && n <= 2099
    if (
      !looksLikeYear(start) &&
      !looksLikeYear(end) &&
      end - start >= 2 &&
      end <= 2000
    ) {
      return end - start
    }
  }
  return null
}

function hasSingleEpisodeMarker(text: string): boolean {
  return SINGLE_EPISODE_PATTERNS.some((re) => re.test(text))
}

function hasEpisodeMarker(filename: string): boolean {
  const base = filename.split('/').pop() ?? filename
  return hasSingleEpisodeMarker(base) || LEADING_EPISODE_NUMBER_RE.test(base)
}

function hasPackMarker(segment: string): boolean {
  const cleaned = segment.replace(SITE_RE, ' ').trim()
  if (!cleaned) {
    return false
  }
  return (
    isSeriesPackTitle(cleaned) ||
    BATCH_RE.test(cleaned) ||
    (episodeRangeSpan(cleaned) ?? 0) >= 2 ||
    SINGLE_SEASON_PATTERNS.some((re) => re.test(cleaned))
  )
}

function extractReleaseGroup(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(INLINE_METADATA_RE, '')
    .trim()
    .replace(VIDEO_EXTENSION_RE, '')
    .trim()
  if (!cleaned) {
    return null
  }
  const tail = cleaned.replace(TRAILING_BRACKETS_RE, '').trim()
  const trailing = TRAILING_GROUP_RE.exec(tail)
  if (trailing?.[1] && trailing[2]) {
    const prefix = trailing[1]
    const group = trailing[2]
    if (isValidReleaseGroup(group) && RELEASE_INDICATOR_RE.test(prefix)) {
      return group
    }
  }
  const leading = LEADING_GROUP_RE.exec(cleaned)
  if (leading?.[1]) {
    const group = leading[1]
    if (isValidReleaseGroup(group) && !isSiteName(group)) {
      return group
    }
  }
  return null
}

function isValidReleaseGroup(token: string): boolean {
  if (!/[a-z]/i.test(token)) {
    return false
  }
  const lower = token.toLowerCase()
  return (
    !NON_GROUP_TOKENS.has(lower) &&
    !(lower in WORD_LANGUAGES) &&
    !EPISODE_OR_VERSION_TOKEN_RE.test(lower)
  )
}

function isSiteName(token: string): boolean {
  SITE_RE.lastIndex = 0
  return SITE_RE.test(token)
}

function firstMatch<T>(
  patterns: ReadonlyArray<readonly [RegExp, T]>,
  text: string,
): T | null {
  for (const [re, value] of patterns) {
    if (re.test(text)) {
      return value
    }
  }
  return null
}
