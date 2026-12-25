import type { SubtitleTrack } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

import {
  FOREIGN_AUDIO_SUBTITLE_LANGUAGE,
  SUBTITLE_PREF_STORAGE_KEY,
} from './constants'
import { baseLanguage, canonicalLanguage } from './track-labels'

export interface SubtitlePreference {
  // Whether subtitles show while the audio is English or of unknown language.
  enabled: boolean
  language: string | null
  // Whether subtitles show while the audio is in another language. On until the viewer turns
  // them off during such a title.
  foreignAudioEnabled: boolean
}

// The on state and language that apply for the audio playing now.
export interface ActiveSubtitlePreference {
  enabled: boolean
  language: string | null
}

export interface SubtitleSelection {
  activeTrackId: string | null
  regularEnabled: boolean
  lastRegularTrackId: string | null
}

const DEFAULT_PREFERENCE: SubtitlePreference = {
  enabled: false,
  language: null,
  foreignAudioEnabled: true,
}

export function activePreference(
  pref: SubtitlePreference,
  foreignAudio: boolean,
): ActiveSubtitlePreference {
  if (!foreignAudio) {
    return { enabled: pref.enabled, language: pref.language }
  }
  return {
    enabled: pref.foreignAudioEnabled,
    language: pref.language ?? FOREIGN_AUDIO_SUBTITLE_LANGUAGE,
  }
}

// Records an on or off choice against the audio it was made for.
export function withEnabled(
  pref: SubtitlePreference,
  enabled: boolean,
  language: string | null,
  foreignAudio: boolean,
): SubtitlePreference {
  return foreignAudio
    ? { ...pref, language, foreignAudioEnabled: enabled }
    : { ...pref, language, enabled }
}

// The preference once the viewer picks a track, or Off with null. A full track turns subtitles on
// for the audio playing and anything else turns them off, and the language follows the track.
export function withPick(
  pref: SubtitlePreference,
  track: { language: string; isForced: boolean } | null,
  foreignAudio: boolean,
): SubtitlePreference {
  return withEnabled(
    pref,
    track !== null && !track.isForced,
    track?.language || pref.language,
    foreignAudio,
  )
}

export function loadSubtitlePreference(): SubtitlePreference {
  try {
    const raw = window.localStorage.getItem(SUBTITLE_PREF_STORAGE_KEY)
    if (!raw) {
      return DEFAULT_PREFERENCE
    }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) {
      return DEFAULT_PREFERENCE
    }
    const candidate = parsed as Record<string, unknown>
    if (typeof candidate.enabled !== 'boolean') {
      return DEFAULT_PREFERENCE
    }
    const language =
      typeof candidate.language === 'string' && candidate.language.trim()
        ? candidate.language.trim()
        : null
    const foreignAudioEnabled =
      typeof candidate.foreignAudioEnabled === 'boolean'
        ? candidate.foreignAudioEnabled
        : DEFAULT_PREFERENCE.foreignAudioEnabled
    return { enabled: candidate.enabled, language, foreignAudioEnabled }
  } catch {
    return DEFAULT_PREFERENCE
  }
}

export function saveSubtitlePreference(pref: SubtitlePreference): void {
  try {
    window.localStorage.setItem(SUBTITLE_PREF_STORAGE_KEY, JSON.stringify(pref))
  } catch {
    // Ignore storage quota or private-browsing failures.
  }
}

function findMatchingTrack(
  tracks: readonly SubtitleTrack[],
  language: string | null | undefined,
): SubtitleTrack | undefined {
  const target = (
    canonicalLanguage(language) ||
    language?.trim() ||
    ''
  ).toLowerCase()
  if (!target) {
    return undefined
  }
  const exact = tracks.filter(
    (track) =>
      (
        canonicalLanguage(track.language) || track.language.trim()
      ).toLowerCase() === target,
  )
  if (exact.length > 0) {
    return exact.find((track) => track.isDefault) ?? exact[0]
  }
  const targetBase = baseLanguage(target)
  if (!targetBase) {
    return undefined
  }
  const byBase = tracks.filter(
    (track) => baseLanguage(track.language) === targetBase,
  )
  if (byBase.length > 0) {
    return byBase.find((track) => track.isDefault) ?? byBase[0]
  }
  return undefined
}

// Compares tags like eng and en as one language.
function sameLanguage(a: string, b: string): boolean {
  const canonical = canonicalLanguage(a)
  return canonical
    ? canonical === canonicalLanguage(b)
    : a.trim().toLowerCase() === b.trim().toLowerCase()
}

// The track of a new stream that is the one playing: same name, else same language and kind.
// Relay and library playlists name tracks by different rules, so the name alone may miss.
export function findSameTrack(
  track: SubtitleTrack,
  tracks: readonly SubtitleTrack[],
): SubtitleTrack | undefined {
  return (
    tracks.find((item) => item.label === track.label) ??
    tracks.find(
      (item) =>
        item.isForced === track.isForced &&
        sameLanguage(item.language, track.language),
    )
  )
}

export function resolveRegularTrack(
  tracks: readonly SubtitleTrack[],
  preferredLanguage: string | null,
): SubtitleTrack | null {
  if (tracks.length === 0) {
    return null
  }
  const regular = tracks.filter((track) => !track.isForced)
  const pool = regular.length > 0 ? regular : tracks
  return (
    findMatchingTrack(pool, preferredLanguage) ??
    pool.find((track) => track.isDefault) ??
    pool[0] ??
    null
  )
}

export function resolveForcedFallbackTrack(
  tracks: readonly SubtitleTrack[],
  preferredLanguage: string | null,
  browserLanguage: string | undefined,
): SubtitleTrack | null {
  const forced = tracks.filter((track) => track.isForced)
  if (forced.length === 0) {
    return null
  }
  const targetLanguage = preferredLanguage || browserLanguage
  return (
    findMatchingTrack(forced, targetLanguage) ??
    forced.find((track) => track.isDefault) ??
    null
  )
}

export function resolveInitialSelection(
  tracks: readonly SubtitleTrack[],
  pref: ActiveSubtitlePreference,
  browserLanguage: string | undefined,
): SubtitleSelection {
  if (tracks.length === 0) {
    return {
      activeTrackId: null,
      regularEnabled: false,
      lastRegularTrackId: null,
    }
  }
  if (pref.enabled) {
    const picked = resolveRegularTrack(tracks, pref.language)
    return {
      activeTrackId: picked?.id ?? null,
      regularEnabled: picked !== null,
      lastRegularTrackId: picked?.id ?? null,
    }
  }
  const forced = resolveForcedFallbackTrack(
    tracks,
    pref.language,
    browserLanguage,
  )
  return {
    activeTrackId: forced?.id ?? null,
    regularEnabled: false,
    lastRegularTrackId: null,
  }
}
