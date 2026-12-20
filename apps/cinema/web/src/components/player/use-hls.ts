import * as React from 'react'
import type Hls from 'hls.js'

import {
  HLS_CODEC_ERRORS,
  HLS_MIME_TYPE,
  HLS_STEREO_AUDIO_GROUP,
  HLS_SURROUND_AUDIO_GROUP,
} from './constants'

// rejected means the server refused the link, so a fresh link may fix it.
export type HlsFailure = 'unsupported' | 'failed' | 'rejected'

// Safari plays HLS itself; other browsers need hls.js.
export function canPlayHlsNatively(): boolean {
  return document.createElement('video').canPlayType(HLS_MIME_TYPE) !== ''
}

// Safari 17.1 and later: hls.js can play through ManagedMediaSource, and the browser can also
// play the same playlist natively. The native copy is what AirPlay sends to the Apple TV.
export function canOfferNativeAlternative(): boolean {
  return 'ManagedMediaSource' in window && canPlayHlsNatively()
}

// ManagedMediaSource playback cannot be AirPlayed itself. Safari picks this child source when
// the viewer starts AirPlay, so the Apple TV loads the playlist directly. hls.js clears all
// source children while it attaches, so this has to be added afterwards.
function addNativeAlternative(video: HTMLVideoElement, url: string) {
  const source = document.createElement('source')
  source.type = HLS_MIME_TYPE
  source.src = url
  source.dataset.nativeAlternative = ''
  video.appendChild(source)
}

function removeNativeAlternative(video: HTMLVideoElement) {
  video.querySelector('source[data-native-alternative]')?.remove()
}

// Browsers always play the stereo group: some decode E-AC-3 through MSE, and hls.js would
// otherwise pick between the two groups by bandwidth.
function dropSurroundLevels(hls: Hls): void {
  const inGroup = (index: number, group: string) =>
    hls.levels[index]?.audioGroups?.includes(group) ?? false
  if (!hls.levels.some((_level, i) => inGroup(i, HLS_STEREO_AUDIO_GROUP))) {
    return
  }
  for (let i = hls.levels.length - 1; i >= 0; i -= 1) {
    if (inGroup(i, HLS_SURROUND_AUDIO_GROUP)) {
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
// Safari also gets the playlist as a native alternative source so AirPlay keeps working.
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
        // Safari plays through ManagedMediaSource, the only kind AirPlay can hand over.
        const offerNative = canOfferNativeAlternative()
        // Loading waits for the manifest so the surround variants are gone before a level is picked.
        const hls = new Hls({
          autoStartLoad: false,
          preferManagedMediaSource: offerNative,
        })
        destroy = () => {
          hls.destroy()
          removeNativeAlternative(video)
          setInstance(null)
        }
        // hls.js retries network errors itself and reports fatal only once it gives up.
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) {
            return
          }
          const status = data.response?.code
          if (HLS_CODEC_ERRORS.has(data.details)) {
            onFailureRef.current('unsupported')
          } else {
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
        if (offerNative) {
          addNativeAlternative(video, url)
        }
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
