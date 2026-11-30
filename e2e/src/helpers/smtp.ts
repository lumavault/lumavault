import type { CapturedEmail, MailInbox } from '../smtp'

const DEFAULT_MAGIC_LINK_SUBJECT = 'Your LumaVault sign-in link'

export interface ParsedEmailBodies {
  readonly text?: string
  readonly html?: string
}

export interface ExtractMagicLinkOptions {
  readonly apiUrl?: string
}

export interface WaitForMagicLinkOptions {
  readonly to: string
  readonly subject?: string | RegExp
  readonly apiUrl?: string
  readonly since?: Date
  readonly timeoutMs?: number
}

export interface MagicLinkDelivery {
  readonly message: CapturedEmail
  readonly url: string
}

interface ParsedPart {
  readonly headers: ReadonlyMap<string, string>
  readonly body: string
}

const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+:(?:\s|$)/
const BOUNDARY_PARAM_PATTERN = /;\s*boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i
const URL_PATTERN = /https?:\/\/[^\s"'<>\]\)]+/g
const HREF_ATTR_PATTERN = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function splitHeaderAndBody(raw: string): ParsedPart {
  const crlfIndex = raw.indexOf('\r\n\r\n')
  const lfIndex = raw.indexOf('\n\n')
  let splitIndex = -1
  let separatorLength = 0

  if (crlfIndex !== -1 && (lfIndex === -1 || crlfIndex <= lfIndex)) {
    splitIndex = crlfIndex
    separatorLength = 4
  } else if (lfIndex !== -1) {
    splitIndex = lfIndex
    separatorLength = 2
  }

  if (splitIndex === -1) {
    return { headers: new Map(), body: raw }
  }

  const headerBlock = raw.slice(0, splitIndex)
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, ' ')
  const lines = unfolded.split(/\r?\n/)
  if (lines.some((line) => line.length > 0 && !HEADER_NAME_PATTERN.test(line))) {
    return { headers: new Map(), body: raw }
  }

  const headers = new Map<string, string>()
  for (const line of lines) {
    if (!line) continue
    const colonIndex = line.indexOf(':')
    if (colonIndex <= 0) continue
    const name = line.slice(0, colonIndex).trim().toLowerCase()
    const value = line.slice(colonIndex + 1).trim()
    if (!headers.has(name)) {
      headers.set(name, value)
    }
  }

  return {
    headers,
    body: raw.slice(splitIndex + separatorLength),
  }
}

function decodeQuotedPrintable(input: string): string {
  const unfolded = input.replace(/=\r?\n/g, '')
  const chunks: Buffer[] = []
  let index = 0

  while (index < unfolded.length) {
    if (
      unfolded[index] === '=' &&
      index + 2 < unfolded.length &&
      /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(index + 1, index + 3))
    ) {
      const byteValue = Number.parseInt(unfolded.slice(index + 1, index + 3), 16)
      chunks.push(Buffer.from([byteValue]))
      index += 3
      continue
    }

    const nextEq = unfolded.indexOf('=', index + 1)
    const end = nextEq === -1 ? unfolded.length : nextEq
    chunks.push(Buffer.from(unfolded.slice(index, end), 'utf8'))
    index = end
  }

  return Buffer.concat(chunks).toString('utf8')
}

function decodeTransferEncoding(body: string, encodingHeader?: string): string {
  const encoding = (encodingHeader ?? '').trim().toLowerCase()
  if (encoding === 'quoted-printable') {
    return decodeQuotedPrintable(body)
  }
  if (encoding === 'base64') {
    return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8')
  }
  return body
}

function splitMultipartParts(body: string, boundary: string): string[] {
  const marker = `--${boundary}`
  const closingMarker = `--${boundary}--`
  const lines = body.split(/\r?\n/)
  const parts: string[] = []
  let inPart = false
  let currentLines: string[] = []

  for (const line of lines) {
    const trimmed = line.replace(/[ \t]+$/, '')
    if (trimmed === closingMarker) {
      if (inPart) {
        parts.push(currentLines.join('\n'))
      }
      inPart = false
      break
    }
    if (trimmed === marker) {
      if (inPart) {
        parts.push(currentLines.join('\n'))
      }
      inPart = true
      currentLines = []
      continue
    }
    if (inPart) {
      currentLines.push(line)
    }
  }

  if (inPart && currentLines.length > 0) {
    parts.push(currentLines.join('\n'))
  }

  return parts
}

function collectPartBodies(
  rawPart: string,
  collected: { text?: string; html?: string },
): void {
  const { headers, body } = splitHeaderAndBody(rawPart)
  const contentType = headers.get('content-type')
  const mediaType = (contentType?.split(';')[0] ?? 'text/plain')
    .trim()
    .toLowerCase()

  if (mediaType.startsWith('multipart/')) {
    const boundaryMatch = contentType ? BOUNDARY_PARAM_PATTERN.exec(contentType) : null
    const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2]
    if (boundary) {
      for (const childRaw of splitMultipartParts(body, boundary)) {
        collectPartBodies(childRaw, collected)
      }
      return
    }
  }

  const decoded = decodeTransferEncoding(
    body,
    headers.get('content-transfer-encoding'),
  )

  if (mediaType === 'text/html') {
    if (collected.html === undefined) {
      collected.html = decoded
    }
    return
  }

  if (mediaType === 'text/plain' || mediaType.startsWith('text/')) {
    if (collected.text === undefined) {
      collected.text = decoded
    }
  }
}

export function parseEmailBodies(raw: string): ParsedEmailBodies {
  const collected: { text?: string; html?: string } = {}
  collectPartBodies(raw, collected)
  return collected
}

function decodeHtmlEntities(input: string): string {
  return input.replace(
    /&(#[xX][0-9a-fA-F]+|#\d+|[A-Za-z]+);/g,
    (fullMatch, entity: string) => {
      if (entity.startsWith('#x') || entity.startsWith('#X')) {
        const codePoint = Number.parseInt(entity.slice(2), 16)
        if (codePoint >= 0 && codePoint <= 0x10ffff) {
          return String.fromCodePoint(codePoint)
        }
        return fullMatch
      }
      if (entity.startsWith('#')) {
        const codePoint = Number.parseInt(entity.slice(1), 10)
        if (codePoint >= 0 && codePoint <= 0x10ffff) {
          return String.fromCodePoint(codePoint)
        }
        return fullMatch
      }
      return NAMED_HTML_ENTITIES[entity.toLowerCase()] ?? fullMatch
    },
  )
}

function cleanMatchedUrl(candidate: string): string {
  return candidate.replace(/[\]>"'),.;!?]+$/, '')
}

function extractUrlsFromPlainText(text: string): string[] {
  const matches = text.match(URL_PATTERN) ?? []
  return matches.map(cleanMatchedUrl).filter(Boolean)
}

function extractUrlsFromHtml(html: string): string[] {
  const urls: string[] = []

  for (const match of html.matchAll(HREF_ATTR_PATTERN)) {
    const rawHref = match[1] ?? match[2] ?? ''
    const decodedHref = cleanMatchedUrl(decodeHtmlEntities(rawHref).trim())
    if (/^https?:\/\//i.test(decodedHref)) {
      urls.push(decodedHref)
    }
  }

  const decodedHtml = decodeHtmlEntities(html)
  for (const url of extractUrlsFromPlainText(decodedHtml)) {
    urls.push(url)
  }

  return urls
}

function uniqueLinks(urls: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const url of urls) {
    if (!seen.has(url)) {
      seen.add(url)
      result.push(url)
    }
  }
  return result
}

export function extractLinks(message: CapturedEmail): string[] {
  const bodies = parseEmailBodies(message.raw)
  const urls: string[] = []

  if (bodies.text !== undefined) {
    urls.push(...extractUrlsFromPlainText(bodies.text))
  }

  if (bodies.html !== undefined) {
    urls.push(...extractUrlsFromHtml(bodies.html))
  }

  return uniqueLinks(urls)
}

export function extractMagicLink(
  message: CapturedEmail,
  options: ExtractMagicLinkOptions = {},
): string {
  const expectedOrigin = options.apiUrl
    ? new URL(options.apiUrl).origin
    : undefined

  for (const candidate of extractLinks(message)) {
    let parsed: URL
    try {
      parsed = new URL(candidate)
    } catch {
      continue
    }

    if (!parsed.pathname.endsWith('/api/auth/magic-link/verify')) {
      continue
    }
    if (expectedOrigin !== undefined && parsed.origin !== expectedOrigin) {
      continue
    }
    const token = parsed.searchParams.get('token')
    if (!token || token.length === 0) {
      continue
    }
    return parsed.toString()
  }

  throw new Error(
    `no magic-link verification URL found in email to ${message.to.join(', ') || '(unknown recipient)'}`,
  )
}

function matchesSubject(
  actual: string | undefined,
  expected: string | RegExp,
): boolean {
  const subject = actual ?? ''
  if (expected instanceof RegExp) {
    return expected.test(subject)
  }
  return subject.includes(expected)
}

export async function waitForMagicLink(
  mail: MailInbox,
  options: WaitForMagicLinkOptions,
): Promise<MagicLinkDelivery> {
  const targetTo = options.to.toLowerCase()
  const targetSubject = options.subject ?? DEFAULT_MAGIC_LINK_SUBJECT
  const sinceTime = options.since?.getTime()

  const message = await mail.waitForMessage(
    (candidate) => {
      if (
        sinceTime !== undefined &&
        candidate.receivedAt.getTime() < sinceTime
      ) {
        return false
      }
      if (!candidate.to.some((addr) => addr.toLowerCase() === targetTo)) {
        return false
      }
      return matchesSubject(candidate.subject, targetSubject)
    },
    options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined,
  )

  const url = extractMagicLink(
    message,
    options.apiUrl !== undefined ? { apiUrl: options.apiUrl } : undefined,
  )

  return { message, url }
}
