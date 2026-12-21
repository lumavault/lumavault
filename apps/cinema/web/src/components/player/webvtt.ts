export type CueStyleTag = 'i' | 'b' | 'u'

export type CueNode =
  | { type: 'text'; text: string }
  | { type: 'br' }
  | { type: 'tag'; tag: CueStyleTag; children: CueNode[] }

export interface SubtitleCue {
  start: number
  end: number
  nodes: CueNode[]
}

const TIMESTAMP_PATTERN = /^(?:(\d{2,}):)?(\d{2}):(\d{2})\.(\d{3})$/
const SKIPPED_BLOCK_PATTERN = /^(?:NOTE|STYLE|REGION)(?:[ \t]|$)/
const ALLOWED_TAGS = new Set<CueStyleTag>(['i', 'b', 'u'])

const VTT_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  nbsp: '\u00A0',
  lrm: '\u200E',
  rlm: '\u200F',
}

function decodeVttEntities(text: string): string {
  return text.replace(
    /&(amp|lt|gt|nbsp|lrm|rlm);/g,
    (match, name: string) => VTT_ENTITIES[name] ?? match,
  )
}

function parseTimestamp(token: string): number | null {
  const match = TIMESTAMP_PATTERN.exec(token)
  if (!match) {
    return null
  }
  const hours = match[1] ? Number(match[1]) : 0
  const minutes = Number(match[2])
  const seconds = Number(match[3])
  const millis = Number(match[4])
  if (minutes >= 60 || seconds >= 60) {
    return null
  }
  return hours * 3600 + minutes * 60 + seconds + millis / 1000
}

function isAllowedStyleTag(name: string): name is CueStyleTag {
  return ALLOWED_TAGS.has(name as CueStyleTag)
}

// Parses one cue's text into safe inline nodes.
export function parseCuePayload(payload: string): CueNode[] {
  const root: CueNode[] = []
  const stack: Array<{ tag: CueStyleTag; children: CueNode[] }> = []

  const currentChildren = () =>
    stack.length > 0 ? stack[stack.length - 1]!.children : root

  const pushText = (raw: string) => {
    const lines = raw.split('\n')
    for (let i = 0; i < lines.length; i += 1) {
      if (i > 0) {
        currentChildren().push({ type: 'br' })
      }
      const segment = lines[i]!
      if (segment.length > 0) {
        currentChildren().push({
          type: 'text',
          text: decodeVttEntities(segment),
        })
      }
    }
  }

  let cursor = 0
  while (cursor < payload.length) {
    const lt = payload.indexOf('<', cursor)
    if (lt === -1) {
      pushText(payload.slice(cursor))
      break
    }
    if (lt > cursor) {
      pushText(payload.slice(cursor, lt))
    }
    const gt = payload.indexOf('>', lt + 1)
    if (gt === -1) {
      pushText(payload.slice(lt))
      break
    }

    const rawTag = payload.slice(lt + 1, gt)
    cursor = gt + 1

    if (rawTag.startsWith('/')) {
      const closingName = rawTag.slice(1).trim().toLowerCase()
      if (isAllowedStyleTag(closingName)) {
        for (let i = stack.length - 1; i >= 0; i -= 1) {
          if (stack[i]!.tag === closingName) {
            stack.length = i
            break
          }
        }
      }
      continue
    }

    // Ignore self-closing tags and any tag other than plain i, b, or u (optionally with VTT classes).
    if (rawTag.trimEnd().endsWith('/')) {
      continue
    }
    const tagMatch = /^([a-zA-Z0-9]+)(?:$|[.\s])/.exec(rawTag)
    const tagName = tagMatch?.[1]?.toLowerCase()
    if (tagName && isAllowedStyleTag(tagName)) {
      const node: { type: 'tag'; tag: CueStyleTag; children: CueNode[] } = {
        type: 'tag',
        tag: tagName,
        children: [],
      }
      currentChildren().push(node)
      stack.push(node)
    }
  }

  return root
}

// MP4 file playback only, from here to the end of the file, with parseTimestamp above.
// LUM-495 deletes it with file playback.
// Parses WebVTT into timed cues with safe inline nodes (i, b, u, line breaks, and decoded text).
export function parseWebVtt(input: string): SubtitleCue[] {
  const normalized = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const blocks = normalized
    .split(/\n{2,}/)
    .map((block) => block.replace(/^\n+|\n+$/g, ''))
    .filter((block) => block.length > 0)

  if (blocks.length === 0) {
    return []
  }

  const headerLine = blocks[0]!.split('\n')[0] ?? ''
  if (!/^WEBVTT(?:[ \t]|$)/.test(headerLine)) {
    return []
  }

  const cues: SubtitleCue[] = []
  for (let i = 1; i < blocks.length; i += 1) {
    const lines = blocks[i]!.split('\n')
    const firstLine = lines[0] ?? ''
    if (SKIPPED_BLOCK_PATTERN.test(firstLine)) {
      continue
    }

    let timingIndex = -1
    if (firstLine.includes('-->')) {
      timingIndex = 0
    } else if (lines.length > 1 && lines[1]!.includes('-->')) {
      timingIndex = 1
    }
    if (timingIndex === -1) {
      continue
    }

    const timingParts = lines[timingIndex]!.split('-->')
    if (timingParts.length !== 2) {
      continue
    }
    const start = parseTimestamp(timingParts[0]!.trim())
    const endToken = timingParts[1]!.trim().split(/[ \t]+/)[0] ?? ''
    const end = parseTimestamp(endToken)
    if (start === null || end === null || end <= start) {
      continue
    }

    const payload = lines.slice(timingIndex + 1).join('\n')
    if (payload.trim().length === 0) {
      continue
    }

    cues.push({
      start,
      end,
      nodes: parseCuePayload(payload),
    })
  }

  return cues
}

export function activeCuesAt(
  cues: readonly SubtitleCue[],
  timeSeconds: number,
): SubtitleCue[] {
  if (!Number.isFinite(timeSeconds)) {
    return []
  }
  return cues.filter((cue) => cue.start <= timeSeconds && timeSeconds < cue.end)
}
