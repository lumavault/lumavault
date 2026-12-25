import * as React from 'react'

import { PROGRESS_REPORT_INTERVAL_MS } from './constants'
import type { ProgressReport } from './player'
import type { TvPlayback } from './use-cast'

// Saves watch progress from the TV's position while a title plays there: every 10 seconds while
// it plays, when it pauses or ends, and when the cast or the page goes away. This is the only
// place the browser reports progress for a cast.
export function useCastProgress(
  tv: TvPlayback,
  onReportProgress: (report: ProgressReport) => void,
) {
  const onReportRef = React.useRef(onReportProgress)
  onReportRef.current = onReportProgress
  const positionRef = React.useRef<ProgressReport | null>(null)
  // The last report sent, so a pause followed by the cast ending saves the position once.
  const sentRef = React.useRef<ProgressReport | null>(null)
  const report = React.useCallback(() => {
    const position = positionRef.current
    if (position && position !== sentRef.current) {
      sentRef.current = position
      onReportRef.current(position)
    }
  }, [])

  // Nothing is saved until the TV knows the title's length, as for the browser's own video. A
  // position of zero is never saved either: a TV that names the start of the title before it
  // has moved to where the viewer was must not wipe that saved position.
  React.useEffect(() => {
    if (tv.duration > 0 && tv.currentTime > 0) {
      // A new object only when the TV has moved, which is how a repeat is told apart.
      positionRef.current = {
        positionMs: BigInt(Math.round(tv.currentTime * 1000)),
        durationMs: BigInt(Math.round(tv.duration * 1000)),
      }
    }
  }, [tv.currentTime, tv.duration])

  const playing = tv.loaded && !tv.paused
  React.useEffect(() => {
    if (!playing) {
      // Paused, ended, or dropped by the TV.
      report()
      return
    }
    const interval = window.setInterval(report, PROGRESS_REPORT_INTERVAL_MS)
    return () => window.clearInterval(interval)
  }, [playing, report])

  React.useEffect(() => {
    window.addEventListener('pagehide', report)
    return () => {
      window.removeEventListener('pagehide', report)
      report()
    }
  }, [report])
}
