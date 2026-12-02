import type { SubtitleTrack } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

import { SUBTITLE_PREF_STORAGE_KEY } from './constants'

export interface SubtitlePreference {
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
}

const languageNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], {
      type: 'language',
      fallback: 'none',
    })
  } catch {
    return null
  }
})()

export function baseLanguage(code: string): string {
  const trimmed = code.trim().toLowerCase()
  if (!trimmed) {
    return ''
  }
  return trimmed.split('-')[0] ?? ''
}

function formatLanguageName(code: string): string {
  const trimmed = code.trim()
  if (!trimmed) {
    return 'Unknown'
  }
  try {
    const formatted = languageNames?.of(trimmed)
    if (formatted) {
      return formatted
    }
  } catch {
    // Fall back to the raw tag if Intl rejects it.
  }
  return trimmed
}

// Uses the track's label when set, falling back to a readable language name and a (Forced) tag.
export function subtitleTrackLabel(
  track: Pick<SubtitleTrack, 'label' | 'language' | 'isForced'>,
): string {
  const base = track.label.trim() || formatLanguageName(track.language)
  if (track.isForced && !/\bforced\b/i.test(base)) {
    return `${base} (Forced)`
  }
  return base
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
    return { enabled: candidate.enabled, language }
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
  const target = language?.trim().toLowerCase()
  if (!target) {
    return undefined
  }
  const exact = tracks.filter(
    (track) => track.language.toLowerCase() === target,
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
  pref: SubtitlePreference,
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
