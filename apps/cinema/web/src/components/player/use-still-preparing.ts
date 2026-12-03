import * as React from 'react'

import { RELAY_WAIT_CHECK_INTERVAL_MS } from './constants'

// While the video waits for data, asks the server on an interval whether the stream is
// still preparing. Short waits never trigger a check, and the answer clears once playback moves.
export function useStillPreparing(
  waiting: boolean,
  check: (() => Promise<boolean>) | undefined,
): boolean {
  const [stillPreparing, setStillPreparing] = React.useState(false)
  const checkRef = React.useRef(check)
  checkRef.current = check
  const enabled = waiting && check !== undefined

  React.useEffect(() => {
    if (!enabled) {
      return
    }
    let active = true
    const interval = window.setInterval(() => {
      checkRef.current?.().then(
        (value) => {
          if (active) {
            setStillPreparing(value)
          }
        },
        // A failed check leaves the message as it was; the next one tries again.
        () => {},
      )
    }, RELAY_WAIT_CHECK_INTERVAL_MS)
    return () => {
      active = false
      window.clearInterval(interval)
      setStillPreparing(false)
    }
  }, [enabled])

  return enabled && stillPreparing
}
