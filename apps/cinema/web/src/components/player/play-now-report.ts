import * as React from 'react'
import { createClient } from '@connectrpc/connect'
import {
  CinemaSourcesService,
  type SourceTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createRpcTransport } from '@lumavault/ui/rpc'
import { cinemaConfig } from '#/config'

import {
  PLAY_NOW_REPORT_BATCH_SIZE,
  PLAY_NOW_REPORT_DELAY_MS,
} from './constants'
import type {
  BufferingSpellReport,
  PlaybackTimingsListener,
} from './use-playback-timings'

// Keepalive lets the browser finish a report sent while the tab is closing.
function createReportClient() {
  return createClient(
    CinemaSourcesService,
    createRpcTransport(cinemaConfig.apiUrl, {
      fetch: (input, init) =>
        globalThis.fetch(input, { ...init, keepalive: true }),
    }),
  )
}

interface Pending {
  firstFrameMs?: number
  spells: BufferingSpellReport[]
}

// Sends a Play now viewing's first frame time at once and its buffering spells in small
// batches. Time is measured from when the calling component mounted, the watch page opening.
export function usePlayNowReport(
  target: SourceTarget,
): PlaybackTimingsListener {
  const [openedAt] = React.useState(() => performance.now())
  const [client] = React.useState(createReportClient)
  const targetRef = React.useRef(target)
  targetRef.current = target
  const pendingRef = React.useRef<Pending>({ spells: [] })
  const firstFrameSentRef = React.useRef(false)
  const timerRef = React.useRef<number | undefined>(undefined)

  const flush = React.useCallback(() => {
    window.clearTimeout(timerRef.current)
    timerRef.current = undefined
    const { firstFrameMs, spells } = pendingRef.current
    if (firstFrameMs === undefined && spells.length === 0) {
      return
    }
    pendingRef.current = { spells: [] }
    // A lost report only costs a data point, so failures are dropped and playback never sees them.
    client
      .reportPlayNowPlayback({
        target: targetRef.current,
        firstFrameMs,
        buffering: spells,
      })
      .catch(() => {})
  }, [client])

  React.useEffect(
    () => () => {
      flush()
    },
    [flush],
  )

  return React.useMemo(
    () => ({
      onFirstFrame: () => {
        if (firstFrameSentRef.current) {
          return
        }
        firstFrameSentRef.current = true
        pendingRef.current.firstFrameMs = Math.round(
          performance.now() - openedAt,
        )
        flush()
      },
      onBufferingSpell: (spell) => {
        const spells = pendingRef.current.spells
        spells.push(spell)
        if (spells.length >= PLAY_NOW_REPORT_BATCH_SIZE) {
          flush()
        } else if (timerRef.current === undefined) {
          timerRef.current = window.setTimeout(flush, PLAY_NOW_REPORT_DELAY_MS)
        }
      },
      onLeave: flush,
    }),
    [flush, openedAt],
  )
}
