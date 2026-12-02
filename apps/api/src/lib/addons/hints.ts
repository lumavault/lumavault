// Reads quality, release, and language hints from the free text add-ons put in stream names.
import { FLAG_LANGUAGES, WORD_LANGUAGES } from './constants.js'
import type {
  AddonHdr,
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

const CODEC_PATTERNS: ReadonlyArray<readonly [RegExp, AddonVideoCodec]> = [
  [/\bav1\b/i, 'av1'],
  [/\b(?:hevc|[xh]\.?265)\b/i, 'hevc'],
  [/\b(?:avc|[xh]\.?264)\b/i, 'h264'],
]

const HDR_PATTERNS: ReadonlyArray<readonly [RegExp, AddonHdr]> = [
  [/\b(?:dolby[ ._-]?vision|dovi|dv)\b/i, 'dolby_vision'],
  [/\bhdr10(?:\+|plus)/i, 'hdr10plus'],
  [/\bhdr10\b/i, 'hdr10'],
  [/\bhdr\b/i, 'hdr'],
]

const UPSCALED_RE = /\bupscal(?:e|ed|ing)\b/i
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
  /^(?:(?:19|20)\d{2}|\d{3,4}[pi]|[48]k|uhd|s\d{1,2}(?:e\d{1,4})?|e\d{1,4}|ep\d{1,4}|\d{2,4}|season|complete|extended|unrated|remastered|proper|repack|imax|bluray|web|webrip|webdl|hdtv|dvdrip|hdrip|brrip|bdrip|remux|cam|hdcam|ts|hdts|tc|telesync|telecine|dvdscr|multi|dual)$/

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

export function parseHdr(text: string): AddonHdr | null {
  return firstMatch(HDR_PATTERNS, text)
}

export function isUpscaled(text: string): boolean {
  return UPSCALED_RE.test(text)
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
 * or nothing. So "The.Matrix.Reloaded.2003" does not match a request for The Matrix.
 */
export function matchesTitle(lines: string[], title: string): boolean {
  const wanted = titleWords(title)
  if (wanted.length === 0) {
    return true
  }
  return lines.some((line) => {
    const base = line.split('/').pop() ?? line
    const got = words(
      base.replace(BRACKETED_RE, ' ').replace(FILE_EXTENSION_RE, ''),
    )
    for (const start of occurrences(got, wanted)) {
      const next = got[start + wanted.length]
      if (next === undefined || AFTER_TITLE_RE.test(next)) {
        return true
      }
    }
    return false
  })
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

function titleWords(title: string): string[] {
  const all = words(title)
  return all.length > 1 && LEADING_ARTICLES.has(all[0] ?? '')
    ? all.slice(1)
    : all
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
