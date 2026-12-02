import * as React from 'react'

// Long enough to skip the keystrokes inside a word, short enough to feel live.
export const SEARCH_DEBOUNCE_MS = 300

export interface DebouncedSearch {
  /** The text in the search box, before it settles. */
  draft: string
  setDraft: (draft: string) => void
  /** Sends the box's text now, without waiting for the pause. */
  submit: () => void
  /** Empties the box and sends an empty query now. */
  clear: () => void
}

/**
 * Holds a search box's text and sends the trimmed text to onQueryChange once typing pauses.
 * query is the search currently applied, so a change from elsewhere, such as Clear or Back,
 * resets the box.
 */
export function useDebouncedSearch(
  query: string,
  onQueryChange: (query: string) => void,
): DebouncedSearch {
  const [draft, setDraft] = React.useState(query)
  // The last query this box sent or adopted, so its own update echoing back never overwrites newer typing.
  const [sent, setSent] = React.useState(query)
  const [seenQuery, setSeenQuery] = React.useState(query)

  if (query !== seenQuery) {
    setSeenQuery(query)
    if (query !== sent) {
      setSent(query)
      setDraft(query)
    }
  }

  function send(value: string) {
    const next = value.trim()
    if (next === sent) return
    setSent(next)
    onQueryChange(next)
  }

  const sendDraft = React.useEffectEvent(() => send(draft))

  React.useEffect(() => {
    if (draft.trim() === sent) return
    const timer = window.setTimeout(() => sendDraft(), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [draft, sent])

  return {
    draft,
    setDraft,
    submit: () => send(draft),
    clear: () => {
      setDraft('')
      send('')
    },
  }
}
