import * as React from 'react'
import type Hls from 'hls.js'
import type { ErrorData, PlaylistContextType, PlaylistLevelType } from 'hls.js'

import {
  HLS_CODEC_ERRORS,
  HLS_MIME_TYPE,
  HLS_STEREO_AUDIO_GROUP,
  HLS_SURROUND_AUDIO_GROUP,
} from './constants'

// rejected means the server refused the link, so a fresh link may fix it. subtitles-rejected
// means it refused a subtitle link while the video plays on.
export type HlsFailure =
  'unsupported' | 'failed' | 'rejected' | 'subtitles-rejected'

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
// the viewer starts AirPlay, so the Apple TV loads the playlist directly. The server signs that
// playlist for an Apple TV, which plays more than Safari does. hls.js clears all source children
// while it attaches, so this has to be added afterwards.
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

// A subtitle playlist or a subtitle piece that failed to load. hls.js loads lazily, so its
// enums are compared by value.
function isSubtitleError(data: ErrorData): boolean {
  return (
    data.context?.type === ('subtitleTrack' as PlaylistContextType) ||
    data.frag?.type === ('subtitle' as PlaylistLevelType)
  )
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
// onManifest runs once the playlist is read and before anything loads, so a subtitle track
// can be chosen before hls.js picks one. onSubtitlesDropped runs when a failed subtitle track
// is turned off.
export function useHls(
  video: HTMLVideoElement | null,
  url: string | undefined,
  airplayUrl: string | undefined,
  onFailure: (failure: HlsFailure) => void,
  onManifest: (hls: Hls) => void,
  onSubtitlesDropped: () => void,
): UseHlsResult {
  const [instance, setInstance] = React.useState<Hls | null>(null)
  const [useNative, setUseNative] = React.useState(false)
  const onFailureRef = React.useRef(onFailure)
  onFailureRef.current = onFailure
  const onManifestRef = React.useRef(onManifest)
  onManifestRef.current = onManifest
  const onSubtitlesDroppedRef = React.useRef(onSubtitlesDropped)
  onSubtitlesDroppedRef.current = onSubtitlesDropped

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
          const status = data.response?.code
          const rejected = status === 401 || status === 403
          if (isSubtitleError(data)) {
            // A subtitle piece that fails stops all loading, so the video plays on without it.
            if (data.fatal) {
              onSubtitlesDroppedRef.current()
              hls.subtitleTrack = -1
              hls.startLoad(video.currentTime)
            }
            if (rejected) {
              onFailureRef.current('subtitles-rejected')
            }
            return
          }
          if (!data.fatal) {
            return
          }
          if (HLS_CODEC_ERRORS.has(data.details)) {
            onFailureRef.current('unsupported')
          } else {
            onFailureRef.current(rejected ? 'rejected' : 'failed')
          }
        })
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          dropSurroundLevels(hls)
          onManifestRef.current(hls)
          hls.startLoad()
        })
        hls.loadSource(url)
        hls.attachMedia(video)
        if (offerNative) {
          addNativeAlternative(video, airplayUrl ?? url)
          // hls.js turns remote playback off on every ManagedMediaSource attach, which hides
          // AirPlay. The alternative source keeps the stream opening with it back on.
          video.disableRemotePlayback = false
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
  }, [video, url, airplayUrl])

  return { hls: instance, useNative }
}
