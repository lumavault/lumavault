// Display-time normalization for Cinema subtitle and audio track labels and language tags.

const CANONICAL_BCP47_RE =
  /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/
const UNKNOWN_LANGUAGE_CODES = new Set(['und', 'unk', 'zxx', 'mul', 'mis'])

const LEADING_TRACK_NUMBER_RE = /^\d+[\s._-]+/
const STANDARD_NAME_VARIANT_RE = /^(.+?)\s*\(([^()]+)\)$/

// Common media languages used to infer a language from an untagged track's raw label.
const COMMON_MEDIA_LANGUAGES = [
  'ar',
  'bg',
  'ca',
  'cs',
  'da',
  'de',
  'el',
  'en',
  'es',
  'et',
  'fa',
  'fi',
  'fil',
  'fr',
  'he',
  'hi',
  'hr',
  'hu',
  'id',
  'is',
  'it',
  'ja',
  'ko',
  'lt',
  'lv',
  'ms',
  'nb',
  'nl',
  'nn',
  'no',
  'pl',
  'pt',
  'ro',
  'ru',
  'sk',
  'sl',
  'sr',
  'sv',
  'th',
  'tl',
  'tr',
  'uk',
  'vi',
  'zh',
] as const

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

const SIGNS_AND_SONGS_RE =
  /\b(?:signs?\s*(?:&|and|\/|\+)\s*songs?|songs?\s*(?:&|and|\/|\+)\s*signs?)\b/i
const SIGNS_ONLY_RE = /\bsigns\b/i
const SONGS_ONLY_RE = /\bsongs\b/i
const COMMENTARY_RE = /\bcommentary\b/i
const AUDIO_DESCRIPTION_RE =
  /\b(?:audio\s+description|descriptive(?:\s+audio)?|visually\s+impaired|ad)\b/i
const NON_CC_RE = /\b(?:non|no)[\s-]*(?:sdh|cc|hi)\b/i
const CC_RE = /\b(?:sdh|cc|hi|hoh|hearing[- ]impaired|closed\s+captions?)\b/i
const FORCED_RE =
  /\b(?:forced(?:\s+only)?|foreign(?:\s+(?:only|parts|dialogue))?|non-english\s+parts)\b/i
const ORIGINAL_AUDIO_RE = /\boriginal\b/i

const CHANNELS_71_RE = /\b7\.1\b/
const CHANNELS_51_RE = /\b5\.1\b/
const CHANNELS_STEREO_RE = /\b(?:2\.0|stereo)\b/i
const CHANNELS_MONO_RE = /\b(?:1\.0|mono)\b/i

const standardLanguageNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], {
      type: 'language',
      languageDisplay: 'standard',
      fallback: 'none',
    })
  } catch {
    try {
      return new Intl.DisplayNames(['en'], {
        type: 'language',
        fallback: 'none',
      })
    } catch {
      return null
    }
  }
})()

let inferredLanguageMap: Map<string, string> | null = null

function foldText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

function getInferredLanguageMap(): Map<string, string> {
  if (inferredLanguageMap) {
    return inferredLanguageMap
  }
  const map = new Map<string, string>()
  for (const code of COMMON_MEDIA_LANGUAGES) {
    const englishName = standardLanguageNames?.of(code)
    if (englishName) {
      map.set(foldText(englishName), code)
    }
    try {
      const nativeNames = new Intl.DisplayNames([code], {
        type: 'language',
        fallback: 'none',
      })
      const nativeName = nativeNames.of(code)
      if (nativeName) {
        map.set(foldText(nativeName), code)
      }
    } catch {
      // Ignore locales unsupported by Intl.DisplayNames.
    }
  }
  inferredLanguageMap = map
  return map
}

// Normalizes a BCP-47 or ISO 639-2 language tag (such as eng or pt_br) to canonical BCP-47,
// or empty string when missing, undetermined, or unknown.
export function canonicalLanguage(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? ''
  if (!trimmed) {
    return ''
  }
  const hyphenated = trimmed.replace(/_/g, '-')
  const lower = hyphenated.toLowerCase()
  if (UNKNOWN_LANGUAGE_CODES.has(lower)) {
    return ''
  }
  let canonical: string | undefined
  try {
    canonical = Intl.getCanonicalLocales(hyphenated)[0]
  } catch {
    return ''
  }
  if (!canonical || !CANONICAL_BCP47_RE.test(canonical)) {
    return ''
  }
  const primary = canonical.split('-')[0] ?? ''
  if (
    !primary ||
    UNKNOWN_LANGUAGE_CODES.has(primary) ||
    (standardLanguageNames && !standardLanguageNames.of(primary))
  ) {
    return ''
  }
  return canonical
}

// Returns the lowercase primary language subtag (for example pt-BR -> pt, eng -> en),
// or empty string when missing or undetermined.
export function baseLanguage(code: string | null | undefined): string {
  const canonical = canonicalLanguage(code)
  if (canonical) {
    return canonical.split('-')[0]!.toLowerCase()
  }
  const trimmed = code?.trim().toLowerCase() ?? ''
  if (!trimmed) {
    return ''
  }
  const primary = trimmed.split(/[-_]/)[0] ?? ''
  return UNKNOWN_LANGUAGE_CODES.has(primary) ? '' : primary
}

interface LanguageParts {
  language: string
  variant: string
}

function formatLanguageParts(code: string | null | undefined): LanguageParts {
  const canonical = canonicalLanguage(code)
  if (!canonical) {
    return { language: '', variant: '' }
  }
  const formatted = standardLanguageNames?.of(canonical)
  if (!formatted) {
    return { language: canonical, variant: '' }
  }
  const match = STANDARD_NAME_VARIANT_RE.exec(formatted)
  if (match) {
    return {
      language: match[1]!.trim(),
      variant: match[2]!.trim(),
    }
  }
  return { language: formatted, variant: '' }
}

function inferLanguageFromLabel(rawLabel: string): string {
  const cleaned = rawLabel.trim().replace(LEADING_TRACK_NUMBER_RE, '')
  if (!cleaned) {
    return ''
  }
  const map = getInferredLanguageMap()
  const tokens = cleaned
    .split(/[\s\-_/|.,()[\]{}]+/)
    .map(foldText)
    .filter(Boolean)
  for (const token of tokens) {
    const code = map.get(token)
    if (code) {
      return code
    }
  }
  return ''
}

function detectVariant(foldedLabel: string): string {
  for (const entry of VARIANT_PATTERNS) {
    if (entry.pattern.test(foldedLabel)) {
      return entry.name
    }
  }
  return ''
}

function formatChannels(channels: number | undefined): string {
  if (!channels || channels <= 0) {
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

function formatWithQualifiers(base: string, qualifiers: string[]): string {
  const unique: string[] = []
  for (const qualifier of qualifiers) {
    if (qualifier && !unique.includes(qualifier)) {
      unique.push(qualifier)
    }
  }
  return unique.length > 0 ? `${base} (${unique.join(', ')})` : base
}

function numberDuplicateLabels(labels: readonly string[]): string[] {
  const counts = new Map<string, number>()
  for (const label of labels) {
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  const seen = new Map<string, number>()
  return labels.map((label) => {
    if ((counts.get(label) ?? 0) <= 1) {
      return label
    }
    const index = (seen.get(label) ?? 0) + 1
    seen.set(label, index)
    return `${label} (${index})`
  })
}

// MP4 file playback only, down to subtitleTrackLabels, with the signs, songs, CC and forced
// patterns above: playlists name tracks on the server. LUM-495 deletes it with file playback.
export interface SubtitleLabelInput {
  label: string
  language: string
  isForced: boolean
}

// Formats a clean subtitle track label, stripping noisy release, provider, bracket, and
// redundant language metadata while keeping meaningful qualifiers in a consistent order.
export function subtitleTrackLabel(track: SubtitleLabelInput): string {
  const rawLabel = track.label.trim().replace(LEADING_TRACK_NUMBER_RE, '')
  const folded = foldText(rawLabel)

  let { language, variant } = formatLanguageParts(track.language)
  if (!language && rawLabel) {
    const inferred = inferLanguageFromLabel(rawLabel)
    if (inferred) {
      ;({ language, variant } = formatLanguageParts(inferred))
    }
  }

  if (!variant && folded) {
    variant = detectVariant(folded)
  }

  const qualifiers: string[] = []
  if (variant) {
    qualifiers.push(variant)
  }
  if (SIGNS_AND_SONGS_RE.test(folded)) {
    qualifiers.push('Signs & Songs')
  } else if (SIGNS_ONLY_RE.test(folded)) {
    qualifiers.push('Signs')
  } else if (SONGS_ONLY_RE.test(folded)) {
    qualifiers.push('Songs')
  }
  if (COMMENTARY_RE.test(folded)) {
    qualifiers.push('Commentary')
  }
  if (AUDIO_DESCRIPTION_RE.test(folded)) {
    qualifiers.push('Audio Description')
  }
  const withoutNegatedCc = folded.replace(NON_CC_RE, '')
  if (CC_RE.test(withoutNegatedCc)) {
    qualifiers.push('CC')
  }
  if (track.isForced || FORCED_RE.test(folded)) {
    qualifiers.push('Forced')
  }

  const base = language || 'Unknown'
  return formatWithQualifiers(base, qualifiers)
}

// Builds display labels for a video's subtitle tracks, numbering duplicates when two tracks
// produce the same normalized label.
export function subtitleTrackLabels(
  tracks: readonly (SubtitleLabelInput & { id: string })[],
): Map<string, string> {
  const numbered = numberDuplicateLabels(tracks.map(subtitleTrackLabel))
  const labels = new Map<string, string>()
  tracks.forEach((track, i) => {
    labels.set(track.id, numbered[i]!)
  })
  return labels
}

export interface AudioLabelInput {
  label?: string
  language?: string
  channels?: number
}

// Formats a clean audio track label (for example "English (5.1)" or "Japanese (Stereo)"),
// dropping raw codec, bitrate, and container noise while keeping Commentary, Audio Description,
// Original, and regional variants.
export function formatAudioTrackLabel(
  track: AudioLabelInput,
  index: number,
): string {
  const rawLabel = (track.label ?? '')
    .trim()
    .replace(LEADING_TRACK_NUMBER_RE, '')
  const folded = foldText(rawLabel)

  let { language, variant } = formatLanguageParts(track.language)
  if (!language && rawLabel) {
    const inferred = inferLanguageFromLabel(rawLabel)
    if (inferred) {
      ;({ language, variant } = formatLanguageParts(inferred))
    }
  }

  if (!variant && folded) {
    variant = detectVariant(folded)
  }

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
  return formatWithQualifiers(base, qualifiers)
}

// Builds display labels for a video's audio tracks, numbering duplicates when two tracks
// produce the same normalized label.
export function formatAudioTrackLabels(
  tracks: readonly AudioLabelInput[],
): string[] {
  return numberDuplicateLabels(
    tracks.map((track, index) => formatAudioTrackLabel(track, index)),
  )
}
