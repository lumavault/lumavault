// Client-side subtitle file parsing, SRT-to-WebVTT conversion, and filename metadata hints.

export const SUBTITLE_ACCEPT_ATTRIBUTE = '.vtt,.srt,text/vtt'

const ACCEPTED_EXTENSIONS = ['.vtt', '.srt'] as const
const WEBVTT_SIGNATURE = 'WEBVTT'
const CANONICAL_BCP47_RE =
  /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/
const SRT_TIMING_RE =
  /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})(?:\s.*)?$/
const ASS_OVERRIDE_RE = /\{\\[^}]*\}/g
const SRT_BREAK_TAG_RE = /<br\s*\/?>/gi
const SRT_STYLE_TAG_RE = /<\/?(?:b|i|u|s|font|span)(?:\s+[^>]*)?\s*\/?>/gi

const FLAG_TOKENS = new Set(['forced', 'sdh', 'cc', 'hi', 'default'])

const languageNames = new Intl.DisplayNames(['en'], {
  type: 'language',
  fallback: 'none',
})

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true })
const windows1252Decoder = new TextDecoder('windows-1252')
const utf8Encoder = new TextEncoder()

export interface PreparedSubtitleUpload {
  bytes: Uint8Array
  filename: string
}

export interface InferredSubtitleMetadata {
  language: string
  label: string
  isDefault: boolean
  isForced: boolean
}

export function isAcceptedSubtitleFile(name: string): boolean {
  const lower = name.toLowerCase()
  return ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

/** Decodes subtitle bytes as UTF-8, falling back to Windows-1252 for legacy SRT files. */
export function decodeSubtitleBytes(bytes: Uint8Array): string {
  try {
    return utf8FatalDecoder.decode(bytes)
  } catch {
    return windows1252Decoder.decode(bytes)
  }
}

/** Formats a canonical BCP-47 language code as an English display name, or empty if unknown. */
export function formatSubtitleLanguage(code: string): string {
  const trimmed = code.trim()
  if (!trimmed) {
    return ''
  }
  try {
    const canonical = Intl.getCanonicalLocales(trimmed.replace(/_/g, '-'))[0]
    if (!canonical) {
      return ''
    }
    return languageNames.of(canonical) ?? ''
  } catch {
    return ''
  }
}

function canonicalKnownLanguage(token: string): string | null {
  const hyphenated = token.trim().replace(/_/g, '-')
  if (!hyphenated || hyphenated.toLowerCase() === 'und') {
    return null
  }
  let canonical: string | undefined
  try {
    canonical = Intl.getCanonicalLocales(hyphenated)[0]
  } catch {
    return null
  }
  if (!canonical || !CANONICAL_BCP47_RE.test(canonical)) {
    return null
  }
  const primary = canonical.split('-')[0]
  if (!primary || primary === 'und' || !languageNames.of(primary)) {
    return null
  }
  return canonical
}

function padTimePart(
  value: string,
  length: number,
  side: 'start' | 'end',
): string {
  return side === 'start'
    ? value.padStart(length, '0')
    : value.padEnd(length, '0')
}

function escapeWebVttText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function cleanSrtCueLine(line: string): string {
  const withoutOverrides = line.replace(ASS_OVERRIDE_RE, '')
  const withBreaks = withoutOverrides.replace(SRT_BREAK_TAG_RE, '\n')
  const withoutTags = withBreaks.replace(SRT_STYLE_TAG_RE, '')
  return withoutTags
    .split('\n')
    .map((part) => escapeWebVttText(part.trimEnd()))
    .join('\n')
}

/**
 * Converts SRT text to valid WebVTT. Handles BOM, CRLF endings, short timestamps, ASS brace
 * overrides, SRT positioning coordinates, and escaping of literal angle brackets and arrows.
 */
export function convertSrtToWebVtt(raw: string): string {
  const normalized = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
  const blocks = normalized.split(/\n[ \t]*\n+/)
  const cues: string[] = []

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((line) => line.replace(/^\uFEFF/, ''))
      .filter((line, index, arr) => {
        if (index === 0 || index === arr.length - 1) {
          return line.trim().length > 0
        }
        return true
      })
    if (lines.length === 0) {
      continue
    }

    let timingIndex = 0
    if (
      lines.length >= 2 &&
      /^\d+$/.test(lines[0]!.trim()) &&
      lines[1]!.includes('-->')
    ) {
      timingIndex = 1
    }

    const timingMatch = SRT_TIMING_RE.exec(lines[timingIndex]!.trim())
    if (!timingMatch) {
      continue
    }

    const [, startH, startM, startS, startMs, endH, endM, endS, endMs] =
      timingMatch
    const start = `${padTimePart(startH!, 2, 'start')}:${startM}:${startS}.${padTimePart(startMs!, 3, 'end')}`
    const end = `${padTimePart(endH!, 2, 'start')}:${endM}:${endS}.${padTimePart(endMs!, 3, 'end')}`

    const payloadLines = lines
      .slice(timingIndex + 1)
      .map(cleanSrtCueLine)
      .filter((line) => line.trim().length > 0)
    if (payloadLines.length === 0) {
      continue
    }

    cues.push(`${start} --> ${end}\n${payloadLines.join('\n')}`)
  }

  if (cues.length === 0) {
    throw new Error('No valid subtitle cues were found in this SRT file.')
  }

  return `${WEBVTT_SIGNATURE}\n\n${cues.join('\n\n')}\n`
}

function isValidWebVttText(text: string): boolean {
  const withoutBom = text.replace(/^\uFEFF/, '')
  if (
    withoutBom.includes('\u0000') ||
    !withoutBom.startsWith(WEBVTT_SIGNATURE)
  ) {
    return false
  }
  if (withoutBom.length === WEBVTT_SIGNATURE.length) {
    return true
  }
  const next = withoutBom[WEBVTT_SIGNATURE.length]
  return next === ' ' || next === '\t' || next === '\r' || next === '\n'
}

/**
 * Validates a picked .vtt or .srt file, converting SRT to UTF-8 WebVTT bytes so the caller
 * can reserve the final byte length and upload with explicit text/vtt MIME type.
 */
export async function prepareSubtitleUpload(
  file: File,
): Promise<PreparedSubtitleUpload> {
  if (!isAcceptedSubtitleFile(file.name)) {
    throw new Error('Choose a .vtt or .srt subtitle file.')
  }
  if (file.size === 0) {
    throw new Error(`${file.name} is empty.`)
  }

  const rawBytes = new Uint8Array(await file.arrayBuffer())
  if (rawBytes.byteLength === 0) {
    throw new Error(`${file.name} is empty.`)
  }

  const lower = file.name.toLowerCase()
  if (lower.endsWith('.srt')) {
    const vttText = convertSrtToWebVtt(decodeSubtitleBytes(rawBytes))
    return {
      bytes: utf8Encoder.encode(vttText),
      filename: `${file.name.slice(0, -4)}.vtt`,
    }
  }

  let vttText: string
  try {
    vttText = utf8FatalDecoder.decode(rawBytes)
  } catch {
    throw new Error('WebVTT files must be valid UTF-8 text.')
  }
  if (!isValidWebVttText(vttText)) {
    throw new Error('This .vtt file must start with a WEBVTT header.')
  }
  return { bytes: rawBytes, filename: file.name }
}

/**
 * Infers language, label, and default/forced flags by scanning trailing dot-separated tokens
 * right-to-left so English title words such as "the" or "one" are never mistaken for languages.
 */
export function inferSubtitleMetadata(
  filename: string,
): InferredSubtitleMetadata {
  const base = filename.replace(/^.*[/\\]/, '').replace(/\.(?:vtt|srt)$/i, '')
  const tokens = base.split('.').filter(Boolean)

  let isForced = false
  let isDefault = false
  let hasSdh = false

  while (tokens.length > 0) {
    const last = tokens[tokens.length - 1]!.toLowerCase()
    if (!FLAG_TOKENS.has(last)) {
      break
    }
    if (last === 'forced') {
      isForced = true
    } else if (last === 'default') {
      isDefault = true
    } else {
      hasSdh = true
    }
    tokens.pop()
  }

  let language = ''
  if (tokens.length > 0) {
    const candidate = canonicalKnownLanguage(tokens[tokens.length - 1]!)
    if (candidate) {
      language = candidate
    }
  }

  const displayName = language ? formatSubtitleLanguage(language) : ''
  const modifiers: string[] = []
  if (hasSdh) {
    modifiers.push('SDH')
  }
  if (isForced) {
    modifiers.push('Forced')
  }
  const label = displayName
    ? modifiers.length > 0
      ? `${displayName} (${modifiers.join(', ')})`
      : displayName
    : ''

  return { language, label, isDefault, isForced }
}
