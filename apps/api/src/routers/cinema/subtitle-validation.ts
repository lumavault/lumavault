// Validation and normalization helpers for Cinema WebVTT subtitle uploads.
// Shared by the subtitles router; this file exports no ApiModule.

const WEBVTT_SIGNATURE = 'WEBVTT'
const WEBVTT_MIME_TYPE = 'text/vtt'
const CANONICAL_BCP47_RE =
  /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/
const CHARSET_PARAM_RE = /^charset=(?:"([^"]+)"|([^\s;]+))$/i

const languageNames = new Intl.DisplayNames(['en'], {
  type: 'language',
  fallback: 'none',
})

const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

export type NormalizedLanguage =
  { ok: true; language: string | null } | { ok: false }

/**
 * Accepts text/vtt with an optional charset=utf-8 parameter. Rejects empty, non-VTT, or
 * unexpected MIME types so signed Gateway URLs never serve HTML or octet-stream.
 */
export function isWebVttMimeType(mimeType: string): boolean {
  const parts = mimeType
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length === 0 || parts[0]?.toLowerCase() !== WEBVTT_MIME_TYPE) {
    return false
  }
  for (let i = 1; i < parts.length; i += 1) {
    const match = CHARSET_PARAM_RE.exec(parts[i]!)
    const charset = (match?.[1] ?? match?.[2] ?? '').toLowerCase()
    if (charset !== 'utf-8' && charset !== 'utf8') {
      return false
    }
  }
  return true
}

/**
 * Verifies bytes decode cleanly as UTF-8 (stripping an optional UTF-8 BOM), contain no NUL
 * bytes, and start with the W3C WebVTT signature followed by EOF, whitespace, or newline.
 */
export function isValidWebVtt(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0) {
    return false
  }
  let text: string
  try {
    text = utf8Decoder.decode(bytes)
  } catch {
    return false
  }
  if (text.includes('\u0000')) {
    return false
  }
  if (!text.startsWith(WEBVTT_SIGNATURE)) {
    return false
  }
  if (text.length === WEBVTT_SIGNATURE.length) {
    return true
  }
  const next = text[WEBVTT_SIGNATURE.length]
  return next === ' ' || next === '\t' || next === '\r' || next === '\n'
}

/**
 * Normalizes a BCP-47 or ISO 639-2/B/T language tag to canonical BCP-47 (for example eng -> en,
 * fre -> fr, pt_br -> pt-BR). Empty strings and und return null; malformed or unknown codes fail.
 */
export function normalizeSubtitleLanguage(raw: string): NormalizedLanguage {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: true, language: null }
  }
  const hyphenated = trimmed.replace(/_/g, '-')
  if (hyphenated.toLowerCase() === 'und') {
    return { ok: true, language: null }
  }
  let canonical: string | undefined
  try {
    canonical = Intl.getCanonicalLocales(hyphenated)[0]
  } catch {
    return { ok: false }
  }
  if (!canonical || !CANONICAL_BCP47_RE.test(canonical)) {
    return { ok: false }
  }
  const primary = canonical.split('-')[0]
  if (!primary || primary === 'und' || !languageNames.of(primary)) {
    return { ok: false }
  }
  return { ok: true, language: canonical }
}
