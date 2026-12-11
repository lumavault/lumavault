import * as React from 'react'

// Tracks which mounted table the "f" shortcut should maximize: the one the
// pointer or focus was last in, or else the first one on the page. Only tables
// that can open their full view take part, so an empty one never claims the key.
const mounted = new Map<string, HTMLElement>()
const listeners = new Set<() => void>()
let lastActive: string | null = null
let primary: string | null = null

function recompute() {
  let next: string | null =
    lastActive !== null && mounted.has(lastActive) ? lastActive : null
  if (next === null) {
    for (const [id, element] of mounted) {
      const current = next === null ? undefined : mounted.get(next)
      if (
        !current ||
        current.compareDocumentPosition(element) &
          Node.DOCUMENT_POSITION_PRECEDING
      ) {
        next = id
      }
    }
  }
  if (next !== primary) {
    primary = next
    for (const listener of listeners) listener()
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** True when this table is the one the "f" shortcut should open. */
export function usePrimaryDataTable(
  id: string,
  ref: React.RefObject<HTMLElement | null>,
  eligible: boolean,
): boolean {
  React.useEffect(() => {
    const element = ref.current
    if (!element || !eligible) return
    mounted.set(id, element)
    recompute()
    const activate = () => {
      lastActive = id
      recompute()
    }
    element.addEventListener('pointerenter', activate)
    element.addEventListener('focusin', activate)
    return () => {
      element.removeEventListener('pointerenter', activate)
      element.removeEventListener('focusin', activate)
      mounted.delete(id)
      if (lastActive === id) lastActive = null
      recompute()
    }
  }, [id, ref, eligible])

  return React.useSyncExternalStore(
    subscribe,
    () => primary === id,
    () => false,
  )
}
