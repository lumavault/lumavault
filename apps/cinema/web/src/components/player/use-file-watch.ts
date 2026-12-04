import * as React from 'react'

import { FILE_CHECK_INTERVAL_MS } from './constants'

interface FileWatchOptions {
  // Resolves the ID of the stored file the title plays now, empty when none is stored.
  check: (() => Promise<string>) | undefined
  // The stored file the player is on, empty while it plays something else.
  fileIdRef: React.RefObject<string>
  // False while paused or loading, so an idle tab sends nothing.
  shouldCheck: () => boolean
  onChange: () => void
}

// Asks every minute whether the title's stored file changed, and calls onChange when it did.
export function useFileWatch({
  check,
  fileIdRef,
  shouldCheck,
  onChange,
}: FileWatchOptions) {
  const latest = React.useRef({ check, shouldCheck, onChange })
  latest.current = { check, shouldCheck, onChange }
  const watching = check !== undefined

  React.useEffect(() => {
    if (!watching) {
      return
    }
    let checking = false
    const interval = window.setInterval(async () => {
      const { check, shouldCheck } = latest.current
      if (checking || !check || !shouldCheck()) {
        return
      }
      checking = true
      try {
        const fileId = await check()
        if (fileId !== '' && fileId !== fileIdRef.current) {
          latest.current.onChange()
        }
      } catch {
        // A failed check is retried on the next tick; the current stream keeps playing.
      } finally {
        checking = false
      }
    }, FILE_CHECK_INTERVAL_MS)
    return () => window.clearInterval(interval)
  }, [watching, fileIdRef])
}
