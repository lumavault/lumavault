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
