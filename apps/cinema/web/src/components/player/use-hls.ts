import * as React from 'react'

import { HLS_MIME_TYPE } from './constants'

export type HlsFailure = 'unsupported' | 'failed'

// Safari plays HLS itself; other browsers need hls.js.
export function canPlayHlsNatively(): boolean {
  return document.createElement('video').canPlayType(HLS_MIME_TYPE) !== ''
}

// Plays an HLS playlist through hls.js, loading the library only when a playlist needs it.
export function useHls(
  video: HTMLVideoElement | null,
  url: string | undefined,
  onFailure: (failure: HlsFailure) => void,
) {
  const onFailureRef = React.useRef(onFailure)
  onFailureRef.current = onFailure

  React.useEffect(() => {
    if (!video || !url) {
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
          onFailureRef.current('unsupported')
          return
        }
        const hls = new Hls()
        destroy = () => hls.destroy()
        // hls.js retries network errors itself and reports fatal only once it gives up.
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (data.fatal) {
            onFailureRef.current('failed')
          }
        })
        hls.loadSource(url)
        hls.attachMedia(video)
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
}
