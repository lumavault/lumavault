import type { SubtitleTrack } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

import {
  FOREIGN_AUDIO_SUBTITLE_LANGUAGE,
  SUBTITLE_PREF_STORAGE_KEY,
} from './constants'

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
    return ''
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

function includesLanguageName(
  label: string,
  code: string,
  languageName: string,
): boolean {
  const lower = label.toLowerCase()
  if (lower.includes(languageName.toLowerCase())) {
    return true
  }
  const base = baseLanguage(code)
  if (base && base !== code.trim().toLowerCase()) {
    const baseName = formatLanguageName(base)
    if (baseName && lower.includes(baseName.toLowerCase())) {
      return true
    }
  }
  return false
}

// Formats a readable track label, normalizing SDH to CC and prepending the language name to qualifier-only labels.
export function subtitleTrackLabel(
  track: Pick<SubtitleTrack, 'label' | 'language' | 'isForced'>,
): string {
  const langName = formatLanguageName(track.language)
  const rawLabel = track.label.trim().replace(/\bsdh\b/gi, 'CC')

  let base: string
  if (!rawLabel) {
    base = langName || 'Unknown'
  } else if (
    !langName ||
    includesLanguageName(rawLabel, track.language, langName)
  ) {
    base = rawLabel
  } else if (/^forced$/i.test(rawLabel)) {
    base = `${langName} (Forced)`
  } else if (/\s*\(forced\)\s*$/i.test(rawLabel)) {
    const qualifier = rawLabel.replace(/\s*\(forced\)\s*$/i, '').trim()
    base = qualifier
      ? `${langName} (${qualifier}, Forced)`
      : `${langName} (Forced)`
  } else if (track.isForced && !/\bforced\b/i.test(rawLabel)) {
    base = `${langName} (${rawLabel}, Forced)`
  } else {
    base = `${langName} (${rawLabel})`
  }

  if (track.isForced && !/\bforced\b/i.test(base)) {
    return `${base} (Forced)`
  }
  return base
}

// Builds display labels for a video's tracks, numbering duplicates when two tracks share the same label.
export function subtitleTrackLabels(
  tracks: readonly Pick<
    SubtitleTrack,
    'id' | 'label' | 'language' | 'isForced'
  >[],
): Map<string, string> {
  const entries = tracks.map((track) => ({
    id: track.id,
    label: subtitleTrackLabel(track),
  }))
  const counts = new Map<string, number>()
  for (const entry of entries) {
    counts.set(entry.label, (counts.get(entry.label) ?? 0) + 1)
  }
  const seen = new Map<string, number>()
  const labels = new Map<string, string>()
  for (const entry of entries) {
    if ((counts.get(entry.label) ?? 0) > 1) {
      const index = (seen.get(entry.label) ?? 0) + 1
      seen.set(entry.label, index)
      labels.set(entry.id, `${entry.label} (${index})`)
    } else {
      labels.set(entry.id, entry.label)
    }
  }
  return labels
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
