// Whether a finished file's audio lets it replace a title's stored copy.
import type { AudioTrackRow, NewAudioTrack } from '#/data/cinema/audio/types.js'
import { FALLBACK_LANGUAGE } from '#/lib/addons/index.js'
import { normalizeLanguageCode } from '#/lib/validation.js'
import { COMMENTARY_RE } from '#/routers/cinema/hls-labels.js'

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
 * plus English. When the main audio is English, the second is the original language. Codes take
 * the form track tags are saved in, where Tagalog is fil and not tl.
 */
export function wantedAudio(
  savedLanguage: string | null,
  originalLanguage: string | null,
): WantedAudio {
  const original = originalLanguage && normalizeLanguageCode(originalLanguage)
  const main = savedLanguage ? normalizeLanguageCode(savedLanguage) : original
  return {
    main,
    second: main === FALLBACK_LANGUAGE ? original : FALLBACK_LANGUAGE,
  }
}

/**
 * Why a new file's audio may not replace the stored copy's, or null when it may. A wanted
 * language the stored copy is tagged with must be tagged in the new file too. Otherwise an
 * untagged track may be the main audio, as the downloader's own check allows. Commentary tracks
 * count on neither side, since nobody watches the title in them.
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
  for (const language of [wanted.main, wanted.second]) {
    if (language && had.has(language) && !has.has(language)) {
      return `the new file loses the stored copy's ${language} audio`
    }
  }
  if (wanted.main && !has.has(wanted.main) && !has.has(null)) {
    return `the new file has no ${wanted.main} audio`
  }
  return null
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
