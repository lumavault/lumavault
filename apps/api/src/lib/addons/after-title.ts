// Decides which words may stand after a title in a release name.
import type { WantedTitle } from './title-match.js'

const YEAR_RE = /^(?:19|20)\d{2}$/

// Which season or episode a release holds: a season or episode marker, a bare episode number
// of two or more digits, or a word for whole seasons. A single digit is left out so Toy
// Story 2 does not match a request for Toy Story.
const EPISODE_RE =
  /^(?:s\d{1,2}(?:e\d{1,4})?|e\d{1,4}|ep\d{1,4}|\d{2,4}|seasons?|complete)$/

// Episode formats read only after a show's name: 1x01, S01E01E02, S01E01v2, 01v2, OVA, and
// the words episode and ep. After a film's name they start another film's name, as in Star
// Wars Episode VI.
const SHOW_EPISODE_RE =
  /^(?:\d{1,2}x\d{1,3}|s\d{1,2}(?:e\d{1,4})+(?:v\d)?|\d{2,4}v\d|ova|episode|ep)$/

// A pixel count, or a picture size such as 1920x800.
const PICTURE_SIZE_RE = /^(?:\d{3,4}[pi]|[48]k|\d{3,4}x\d{3,4})$/

// Words that say how a release was made, not which film it is.
const RELEASE_WORDS: ReadonlySet<string> = new Set([
  // Cuts and editions that stand as one word.
  'extended',
  'unrated',
  'remastered',
  'proper',
  'repack',
  'imax',
  'theatrical',
  'redux',
  'uncut',
  'criterion',
  'restored',
  // Sources.
  'bluray',
  'bd',
  'bdrip',
  'bdremux',
  'brrip',
  'remux',
  'web',
  'webrip',
  'webdl',
  'hdtv',
  'hdrip',
  'dvd',
  'dvdrip',
  'dvdscr',
  'cam',
  'hdcam',
  'ts',
  'hdts',
  'tc',
  'telesync',
  'telecine',
  // Picture.
  'uhd',
  'fhd',
  'hd',
  'hdr',
  'dv',
  // The codec and audio names the release parser reads.
  'hevc',
  'h265',
  'x265',
  'avc',
  'h264',
  'x264',
  'av1',
  'xvid',
  'divx',
  'truehd',
  'dts',
  'eac3',
  'ddp',
  'ac3',
  'dd',
  'flac',
  'opus',
  'mp3',
  'aac',
  // Streaming services.
  'nf',
  'amzn',
  'dsnp',
  'hmax',
  'atvp',
  'itunes',
  // More than one audio track.
  'multi',
  'dual',
])

// Release words written as more than one word, read only as the whole phrase. Special alone
// is not an edition, so Law and Order does not match Law and Order Special Victims Unit. A
// longer phrase stands before a shorter one that starts it.
const RELEASE_PHRASES: ReadonlyArray<readonly string[]> = [
  ['directors', 'cut'],
  ['theatrical', 'cut'],
  ['final', 'cut'],
  ['special', 'edition'],
  ['ultimate', 'edition'],
  ['collectors', 'edition'],
  ['limited', 'edition'],
  ['anniversary', 'edition'],
  ['open', 'matte'],
  // Words above that names also write in two parts, as in WEB-DL, so the walk to the year
  // does not end at the second part.
  ['blu', 'ray'],
  ['web', 'dl'],
  ['web', 'rip'],
  ['bd', 'rip'],
  ['br', 'rip'],
  ['dvd', 'rip'],
  ['dvd', 'scr'],
  ['hd', 'rip'],
  ['hd', 'tv'],
  ['h', '264'],
  ['h', '265'],
  ['x', '264'],
  ['x', '265'],
]

// An audio name, alone or joined to the first digit of its channel count as in DD5.1.
const AUDIO_RE = /^(?:dd|ddp|ac3|eac3|aac|dts|truehd|flac|opus)([1-7])?$/
// Audio names written as more than one word, the longer before the shorter that starts it.
const AUDIO_PHRASES: ReadonlyArray<readonly string[]> = [
  ['dts', 'hd', 'ma'],
  ['dts', 'hd'],
  ['true', 'hd'],
  ['e', 'ac', '3'],
  ['e', 'ac3'],
  ['eac', '3'],
  ['ac', '3'],
  ['dolby', 'digital', 'plus'],
  ['dolby', 'digital'],
]
const CHANNELS_RE = /^[1-7]$/
const SUB_CHANNELS_RE = /^[01]$/

// The count before Anniversary, as in 10th Anniversary.
const ORDINAL_RE = /^\d{1,3}(?:st|nd|rd|th)$/

/**
 * True when the words from a place on may follow a title: nothing, or a release word, an
 * episode marker or a year. For a movie, the first year reached through such words must fit.
 */
export function mayFollowTitle(
  got: string[],
  start: number,
  wanted: WantedTitle,
): boolean {
  let at = start
  while (at < got.length) {
    const word = got[at] ?? ''
    if (YEAR_RE.test(word)) {
      return yearFits(got, at, wanted)
    }
    const length = releaseWordLength(got, at) || episodeLength(word, wanted)
    if (length === 0) {
      return at > start
    }
    at += length
  }
  return true
}

/**
 * False when the word at a place is a year that is not the movie's. Release names carry
 * IMDb's year, the first showing anywhere, and a festival premiere can put that a year
 * before TMDB's release date. Some carry the year after it. That fits only when a release
 * word or the end of the name follows, so the race broadcast F1 2026 R04 Miami is not the
 * 2025 film F1.
 */
export function yearFits(
  got: string[],
  at: number,
  wanted: WantedTitle,
): boolean {
  const year = wanted.kind === 'movie' ? wanted.year : null
  if (year === null || !YEAR_RE.test(got[at] ?? '')) {
    return true
  }
  const named = Number(got[at])
  if (named === year || named === year - 1) {
    return true
  }
  return (
    named === year + 1 &&
    (at + 1 >= got.length || releaseWordLength(got, at + 1) > 0)
  )
}

// How many words the release word or phrase at a place takes, or 0 when there is none.
function releaseWordLength(got: string[], at: number): number {
  const word = got[at] ?? ''
  if (ORDINAL_RE.test(word) && got[at + 1] === 'anniversary') {
    return got[at + 2] === 'edition' ? 3 : 2
  }
  return (
    phraseLength(RELEASE_PHRASES, got, at) ||
    audioLength(got, at) ||
    (RELEASE_WORDS.has(word) || PICTURE_SIZE_RE.test(word) ? 1 : 0)
  )
}

function phraseLength(
  phrases: ReadonlyArray<readonly string[]>,
  got: string[],
  at: number,
): number {
  const phrase = phrases.find((words) =>
    words.every((expected, i) => got[at + i] === expected),
  )
  return phrase?.length ?? 0
}

// How many words an audio name and its channel count take: DD5.1, DDP 5.1, AAC2.0 and
// DTS-HD MA 7.1 all name a track, and the count must not end the walk to the year.
function audioLength(got: string[], at: number): number {
  const joined = AUDIO_RE.exec(got[at] ?? '')
  if (joined?.[1]) {
    return SUB_CHANNELS_RE.test(got[at + 1] ?? '') ? 2 : 1
  }
  const name = phraseLength(AUDIO_PHRASES, got, at) || (joined ? 1 : 0)
  const hasCount =
    CHANNELS_RE.test(got[at + name] ?? '') &&
    SUB_CHANNELS_RE.test(got[at + name + 1] ?? '')
  return name > 0 && hasCount ? name + 2 : name
}

function episodeLength(word: string, wanted: WantedTitle): number {
  const isEpisode =
    EPISODE_RE.test(word) ||
    (wanted.kind === 'series' && SHOW_EPISODE_RE.test(word))
  return isEpisode ? 1 : 0
}
