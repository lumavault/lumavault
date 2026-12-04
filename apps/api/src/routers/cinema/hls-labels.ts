// Display-time normalization for Cinema HLS master playlist audio track names and language tags.
// Shared by the Cinema HLS router; this file exports no ApiModule.

import type { AudioTrackRow } from '#/data/cinema/audio/types.js'

const CANONICAL_BCP47_RE =
  /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/
const UNKNOWN_LANGUAGE_CODES = new Set(['und', 'unk', 'zxx', 'mul', 'mis'])
const LEADING_TRACK_NUMBER_RE = /^\d+[\s._-]+/
const STANDARD_NAME_VARIANT_RE = /^(.+?)\s*\(([^()]+)\)$/

const VARIANT_PATTERNS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  {
    name: 'Latin America',
    pattern: /\b(?:latin\s+america(?:n)?|latam|latino(?:america)?)\b/i,
  },
  {
    name: 'European',
    pattern: /\b(?:european|castilian|castellano|iberian)\b/i,
  },
  { name: 'Spain', pattern: /\b(?:spain|espana)\b/i },
  { name: 'Mexico', pattern: /\b(?:mexico|mexican)\b/i },
  { name: 'Brazil', pattern: /\b(?:brazil(?:ian)?|brasil(?:eiro)?)\b/i },
  { name: 'Portugal', pattern: /\bportugal\b/i },
  { name: 'Canada', pattern: /\b(?:canada|canadian|quebec(?:ois)?)\b/i },
  { name: 'Simplified', pattern: /\b(?:simplified|chs)\b|简体/i },
  { name: 'Traditional', pattern: /\b(?:traditional|cht|big5)\b|繁體/i },
  { name: 'Cantonese', pattern: /\b(?:cantonese|yue)\b|粵語|粤语/i },
  { name: 'Mandarin', pattern: /\bmandarin\b/i },
  { name: 'Hong Kong', pattern: /\bhong\s*kong\b/i },
  { name: 'Taiwan', pattern: /\btaiwan(?:ese)?\b/i },
  { name: 'UK', pattern: /\b(?:uk|british|united\s+kingdom)\b/i },
  { name: 'US', pattern: /\b(?:us|usa|american|united\s+states)\b/i },
]

const ORIGINAL_AUDIO_RE = /\boriginal\b/i
const COMMENTARY_RE = /\bcommentary\b/i
const AUDIO_DESCRIPTION_RE =
  /\b(?:audio\s+description|descriptive(?:\s+audio)?|visually\s+impaired|ad)\b/i

const CHANNELS_71_RE = /\b7\.1\b/
const CHANNELS_51_RE = /\b5\.1\b/
const CHANNELS_STEREO_RE = /\b(?:2\.0|stereo)\b/i
const CHANNELS_MONO_RE = /\b(?:1\.0|mono)\b/i

const standardLanguageNames = new Intl.DisplayNames(['en'], {
  type: 'language',
  languageDisplay: 'standard',
  fallback: 'none',
})

function foldText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

// Normalizes a BCP-47 or ISO 639-2 tag to canonical BCP-47, or "und" when missing or unknown.
export function canonicalHlsLanguage(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? ''
  if (!trimmed) {
    return 'und'
  }
  const hyphenated = trimmed.replace(/_/g, '-')
  if (UNKNOWN_LANGUAGE_CODES.has(hyphenated.toLowerCase())) {
    return 'und'
  }
  let canonical: string | undefined
  try {
    canonical = Intl.getCanonicalLocales(hyphenated)[0]
  } catch {
    return 'und'
  }
  if (!canonical || !CANONICAL_BCP47_RE.test(canonical)) {
    return 'und'
  }
  const primary = canonical.split('-')[0] ?? ''
  if (
    !primary ||
    UNKNOWN_LANGUAGE_CODES.has(primary) ||
    !standardLanguageNames.of(primary)
  ) {
    return 'und'
  }
  return canonical
}

function formatLanguageParts(code: string | null | undefined): {
  language: string
  variant: string
} {
  const canonical = canonicalHlsLanguage(code)
  if (canonical === 'und') {
    return { language: '', variant: '' }
  }
  const formatted = standardLanguageNames.of(canonical)
  if (!formatted) {
    return { language: canonical, variant: '' }
  }
  const match = STANDARD_NAME_VARIANT_RE.exec(formatted)
  if (match) {
    return { language: match[1]!.trim(), variant: match[2]!.trim() }
  }
  return { language: formatted, variant: '' }
}

function detectVariant(foldedLabel: string): string {
  for (const entry of VARIANT_PATTERNS) {
    if (entry.pattern.test(foldedLabel)) {
      return entry.name
    }
  }
  return ''
}

function formatChannels(channels: number): string {
  if (channels <= 0) {
    return ''
  }
  if (channels === 1) {
    return 'Mono'
  }
  if (channels === 2) {
    return 'Stereo'
  }
  if (channels === 6) {
    return '5.1'
  }
  if (channels === 8) {
    return '7.1'
  }
  return `${channels}ch`
}

function inferChannelsFromLabel(rawLabel: string): string {
  if (CHANNELS_71_RE.test(rawLabel)) {
    return '7.1'
  }
  if (CHANNELS_51_RE.test(rawLabel)) {
    return '5.1'
  }
  if (CHANNELS_STEREO_RE.test(rawLabel)) {
    return 'Stereo'
  }
  if (CHANNELS_MONO_RE.test(rawLabel)) {
    return 'Mono'
  }
  return ''
}

// Formats a single HLS audio track display name (for example "English (5.1)" or
// "Japanese (Commentary, Stereo)"), stripping raw codec, bitrate, and container noise.
export function formatHlsAudioTrackName(
  track: Pick<AudioTrackRow, 'label' | 'language' | 'channels' | 'streamIndex'>,
  index: number,
): string {
  const rawLabel = track.label.trim().replace(LEADING_TRACK_NUMBER_RE, '')
  const folded = foldText(rawLabel)
  const { language, variant: tagVariant } = formatLanguageParts(track.language)
  const variant = tagVariant || (folded ? detectVariant(folded) : '')

  const qualifiers: string[] = []
  if (variant) {
    qualifiers.push(variant)
  }
  if (ORIGINAL_AUDIO_RE.test(folded)) {
    qualifiers.push('Original')
  }
  if (COMMENTARY_RE.test(folded)) {
    qualifiers.push('Commentary')
  }
  if (AUDIO_DESCRIPTION_RE.test(folded)) {
    qualifiers.push('Audio Description')
  }
  const channelLayout =
    formatChannels(track.channels) || inferChannelsFromLabel(rawLabel)
  if (channelLayout) {
    qualifiers.push(channelLayout)
  }

  const base = language || `Audio ${index + 1}`
  return qualifiers.length > 0 ? `${base} (${qualifiers.join(', ')})` : base
}

// Formats unique HLS NAME values for every audio track in a master playlist, numbering
// duplicates (for example "English (5.1) (1)", "English (5.1) (2)").
export function formatHlsAudioTrackNames(
  tracks: readonly Pick<
    AudioTrackRow,
    'label' | 'language' | 'channels' | 'streamIndex'
  >[],
): string[] {
  const raw = tracks.map((track, index) =>
    formatHlsAudioTrackName(track, index),
  )
  const counts = new Map<string, number>()
  for (const label of raw) {
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  const seen = new Map<string, number>()
  return raw.map((label) => {
    if ((counts.get(label) ?? 0) <= 1) {
      return label
    }
    const n = (seen.get(label) ?? 0) + 1
    seen.set(label, n)
    return `${label} (${n})`
  })
}
