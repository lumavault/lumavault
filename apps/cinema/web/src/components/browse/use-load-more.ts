import * as React from 'react'

// Start the next page while the sentinel is still this far below the fold.
const PRELOAD_MARGIN = '800px 0px'

/** Calls onLoadMore whenever the returned ref's element scrolls near the viewport. */
export function useLoadMore(
  enabled: boolean,
  onLoadMore: () => void,
): React.RefCallback<HTMLElement> {
  const latest = React.useRef(onLoadMore)
  React.useEffect(() => {
    latest.current = onLoadMore
  })

  const [element, setElement] = React.useState<HTMLElement | null>(null)
  React.useEffect(() => {
    if (!element || !enabled) {
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          latest.current()
        }
      },
      { rootMargin: PRELOAD_MARGIN },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, enabled])

  return setElement
}
