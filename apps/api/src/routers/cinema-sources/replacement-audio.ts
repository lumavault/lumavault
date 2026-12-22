// Whether a finished file's audio lets it replace a title's stored copy.
import type { AudioTrackRow, NewAudioTrack } from '#/data/cinema/audio/types.js'
import { FALLBACK_LANGUAGE } from '#/lib/addons/index.js'

/** The languages a title's copy should have, as ISO 639-1 codes, null when unknown. */
export interface WantedAudio {
  main: string | null
  second: string | null
}

type TrackLanguage = Pick<AudioTrackRow | NewAudioTrack, 'language'>

/**
 * A title's wanted languages: its saved main audio, or the original language when none is saved,
 * plus English. When the main audio is English, the second is the original language.
 */
export function wantedAudio(
  savedLanguage: string | null,
  originalLanguage: string | null,
): WantedAudio {
  const main = savedLanguage ?? originalLanguage
  return {
    main,
    second: main === FALLBACK_LANGUAGE ? originalLanguage : FALLBACK_LANGUAGE,
  }
}

/**
 * Why a new file's audio may not replace the stored copy's, or null when it may. A wanted
 * language the stored copy is tagged with must be tagged in the new file too. Otherwise an
 * untagged track may be the main audio, as the downloader's own check allows.
 */
export function audioRefusal(
  wanted: WantedAudio,
  stored: readonly TrackLanguage[],
  next: readonly TrackLanguage[],
): string | null {
  if (next.length === 0) {
    return stored.length === 0 ? null : 'the new file has no audio'
  }
  const had = new Set(stored.map(taggedLanguage))
  const has = new Set(next.map(taggedLanguage))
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

// The ISO 639-1 part of a track's tag, or null when the tag is missing or mul, for several
// languages, so the track could be in any.
function taggedLanguage(track: TrackLanguage): string | null {
  const language = track.language?.split('-')[0]?.toLowerCase()
  return !language || language === 'mul' ? null : language
}
