import * as React from 'react'
import type Hls from 'hls.js'

import { HLS_MIME_TYPE } from './constants'

// The API's audio group IDs. A master with a fallback offers each track in both groups.
const STEREO_AUDIO_GROUP = 'stereo'
const SURROUND_AUDIO_GROUP = 'surround'

// rejected means the server refused the link, so a fresh link may fix it.
export type HlsFailure = 'unsupported' | 'failed' | 'rejected'

// Safari plays HLS itself; other browsers need hls.js.
export function canPlayHlsNatively(): boolean {
  return document.createElement('video').canPlayType(HLS_MIME_TYPE) !== ''
}

// Browsers always play the stereo group: some decode E-AC-3 through MSE, and hls.js would
// otherwise pick between the two groups by bandwidth.
function dropSurroundLevels(hls: Hls): void {
  const inGroup = (index: number, group: string) =>
    hls.levels[index]?.audioGroups?.includes(group) ?? false
  if (!hls.levels.some((_level, i) => inGroup(i, STEREO_AUDIO_GROUP))) {
    return
  }
  for (let i = hls.levels.length - 1; i >= 0; i -= 1) {
    if (inGroup(i, SURROUND_AUDIO_GROUP)) {
      hls.removeLevel(i)
    }
  }
}

export interface UseHlsResult {
  hls: Hls | null
  // True once hls.js reports MSE is unsupported and the browser can play HLS natively.
  useNative: boolean
}

// Plays an HLS playlist through hls.js, loading the library only when a playlist needs it.
// Prefers hls.js whenever Hls.isSupported() is true because newer Chrome releases report
// "maybe" for application/vnd.apple.mpegurl without supporting fMP4 byte-range HLS natively.
export function useHls(
  video: HTMLVideoElement | null,
  url: string | undefined,
  onFailure: (failure: HlsFailure) => void,
): UseHlsResult {
  const [instance, setInstance] = React.useState<Hls | null>(null)
  const [useNative, setUseNative] = React.useState(false)
  const onFailureRef = React.useRef(onFailure)
  onFailureRef.current = onFailure

  React.useEffect(() => {
    setUseNative(false)
    if (!video || !url) {
      setInstance(null)
      return
    }
    let cancelled = false
    let destroy: (() => void) | undefined
    import('hls.js')
      .then(({ default: Hls }) => {
        if (cancelled) {
          return
        }
        if (!Hls.isSupported()) {
          if (canPlayHlsNatively()) {
            setUseNative(true)
          } else {
            onFailureRef.current('unsupported')
          }
          return
        }
        // Loading waits for the manifest so the surround variants are gone before a level is picked.
        const hls = new Hls({ autoStartLoad: false })
        destroy = () => {
          hls.destroy()
          setInstance(null)
        }
        // hls.js retries network errors itself and reports fatal only once it gives up.
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (data.fatal) {
            const status = data.response?.code
            onFailureRef.current(
              status === 401 || status === 403 ? 'rejected' : 'failed',
            )
          }
        })
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          dropSurroundLevels(hls)
          hls.startLoad()
        })
        hls.loadSource(url)
        hls.attachMedia(video)
        setInstance(hls)
      })
      .catch(() => {
        if (!cancelled) {
          onFailureRef.current('failed')
        }
      })
    return () => {
      cancelled = true
      destroy?.()
    }
  }, [video, url])

  return { hls: instance, useNative }
}
