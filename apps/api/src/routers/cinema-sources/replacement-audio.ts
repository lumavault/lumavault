// Whether a finished file's audio lets it replace a title's stored copy.
import type { AudioTrackRow, NewAudioTrack } from '#/data/cinema/audio/types.js'
import { FALLBACK_LANGUAGE } from '#/lib/addons/index.js'
import { normalizeLanguageCode } from '#/lib/validation.js'
import { COMMENTARY_RE } from '#/routers/cinema/hls-labels.js'

import { UNKNOWN_LANGUAGE } from './constants.js'

/** The languages a title's copy should have, as ISO 639-1 codes, null when unknown. */
export interface WantedAudio {
  main: string | null
  second: string | null
}

type ReplacementTrack = Pick<
  AudioTrackRow | NewAudioTrack,
  'language' | 'label'
>

/**
 * A title's wanted languages: its saved main audio, or the original language when none is saved,
 * plus English. When the main audio is English, the second is the original language.
 */
export function wantedAudio(
  savedLanguage: string | null,
  originalLanguage: string | null,
): WantedAudio {
  const original = trackCode(originalLanguage)
  const main = trackCode(savedLanguage) ?? original
  return {
    main,
    second: main === FALLBACK_LANGUAGE ? original : FALLBACK_LANGUAGE,
  }
}

/**
 * Why a new file's audio may not replace the stored copy's, or null when it may. A wanted
 * language the stored copy is tagged with must be tagged in the new file too, but a copy known to
 * lack the main audio may lose its second language for it. Otherwise an untagged track may be the
 * main audio, as the downloader's own check allows. Commentary tracks count on neither side,
 * since nobody watches the title in them.
 */
export function audioRefusal(
  wanted: WantedAudio,
  stored: readonly ReplacementTrack[],
  next: readonly ReplacementTrack[],
): string | null {
  const had = spokenLanguages(stored)
  const has = spokenLanguages(next)
  if (has.size === 0) {
    return had.size === 0 ? null : 'the new file has no audio'
  }
  const gainsMain =
    wanted.main !== null &&
    has.has(wanted.main) &&
    !had.has(wanted.main) &&
    !had.has(null)
  const kept = gainsMain ? [] : [wanted.main, wanted.second]
  for (const language of kept) {
    if (language && had.has(language) && !has.has(language)) {
      return `the new file loses the stored copy's ${language} audio`
    }
  }
  if (wanted.main && !has.has(wanted.main) && !has.has(null)) {
    return `the new file has no ${wanted.main} audio`
  }
  return null
}

/**
 * Which wanted language a stored copy lacks: the main audio, or for an episode the second
 * language beside it. Null when it lacks neither, when the main audio is not known, and when any
 * track is untagged, since that track may be the one that seems missing.
 */
export function missingAudio(
  wanted: WantedAudio,
  stored: readonly ReplacementTrack[],
  isEpisode: boolean,
): 'main' | 'second' | null {
  const has = spokenLanguages(stored)
  if (wanted.main === null || has.size === 0 || has.has(null)) {
    return null
  }
  if (!has.has(wanted.main)) {
    return 'main'
  }
  return isEpisode && wanted.second !== null && !has.has(wanted.second)
    ? 'second'
    : null
}

/**
 * The second language a new file must have because audioRefusal would not let the stored copy lose
 * it, or null when it may be lost or the stored copy is not tagged with it.
 */
export function keptSecond(
  wanted: WantedAudio,
  stored: readonly ReplacementTrack[],
): string | null {
  const { languages, untagged } = lackedAudio(wanted, stored)
  const lacksMain = wanted.main !== null && languages.includes(wanted.main)
  return wanted.second === null ||
    languages.includes(wanted.second) ||
    (lacksMain && !untagged)
    ? null
    : wanted.second
}

/**
 * Why a file fetched for a language the stored copy lacks may not replace it, or null when it
 * may. On top of audioRefusal it must be tagged with that language, since it can be of the same
 * or lower quality than the stored copy.
 */
export function missingAudioRefusal(
  wanted: WantedAudio,
  stored: readonly ReplacementTrack[],
  next: readonly ReplacementTrack[],
  isEpisode: boolean,
): string | null {
  const refusal = audioRefusal(wanted, stored, next)
  if (refusal !== null) {
    return refusal
  }
  const missing = missingAudio(wanted, stored, isEpisode)
  if (missing === null) {
    return 'the stored copy no longer lacks an audio language'
  }
  const language = wanted[missing]
  return spokenLanguages(next).has(language)
    ? null
    : `the new file has no track tagged ${language}`
}

/** The wanted languages no track of a file is tagged with, and whether any track is untagged. */
export function lackedAudio(
  wanted: WantedAudio,
  tracks: readonly ReplacementTrack[],
): { languages: string[]; untagged: boolean } {
  const has = spokenLanguages(tracks)
  return {
    languages: [...new Set([wanted.main, wanted.second])].flatMap((language) =>
      language === null || has.has(language) ? [] : [language],
    ),
    untagged: has.has(null),
  }
}

/**
 * The languages a stored copy's tracks are in, each once. A language among the known codes is
 * written as that code, since a track's tag can differ from the code a request uses, and a track
 * that could be in any language is und.
 */
export function storedLanguages(
  stored: readonly ReplacementTrack[],
  known: readonly (string | null)[],
): string[] {
  return [...spokenLanguages(stored)].map((language) => {
    if (language === null) {
      return UNKNOWN_LANGUAGE
    }
    const code = known.find((known) => trackCode(known) === language)
    // Tagalog's tag is fil, but a request names it tl.
    return code ?? (language === 'fil' ? 'tl' : language)
  })
}

// A language code in the form a track's tag is compared in: Tagalog is fil and not tl, and
// Serbo-Croatian is sr and not sh.
function trackCode(code: string | null): string | null {
  const normalized = code && normalizeLanguageCode(code)
  return normalized?.split('-')[0] ?? null
}

function spokenLanguages(
  tracks: readonly ReplacementTrack[],
): Set<string | null> {
  return new Set(
    tracks
      .filter((track) => !COMMENTARY_RE.test(track.label ?? ''))
      .map(taggedLanguage),
  )
}

// The ISO 639-1 part of a track's tag, or null when the tag is missing or mul, for several
// languages, so the track could be in any.
function taggedLanguage(track: ReplacementTrack): string | null {
  const language = track.language?.split('-')[0]?.toLowerCase()
  return !language || language === 'mul' ? null : language
}
