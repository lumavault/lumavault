import * as React from 'react'
import type { PlaybackSource } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import Hls, { type ErrorData } from 'hls.js'

import { HLS_MIME_TYPE } from './constants'

export function supportsNativeHls(): boolean {
  if (typeof document === 'undefined') {
    return false
  }
  return document.createElement('video').canPlayType(HLS_MIME_TYPE) !== ''
}

interface UseHlsOptions {
  video: HTMLVideoElement | null
  source: PlaybackSource
  attempt: number
  hasExpired: (source: PlaybackSource) => boolean
  // Returns false when a refresh was already tried, so the error is handled as fatal instead.
  onExpired: () => boolean
  onError: (kind: 'unsupported' | 'failed') => void
}

// Attaches hls.js to the video element when playing an HLS stream in MSE-capable browsers.
// Always prefer hls.js when Hls.isSupported() is true because newer Chrome releases report
// "maybe" for application/vnd.apple.mpegurl without supporting fMP4 byte-range HLS natively.
export function useHls({
  video,
  source,
  attempt,
  hasExpired,
  onExpired,
  onError,
}: UseHlsOptions): { hls: Hls | null; useHlsJs: boolean } {
  const [hls, setHls] = React.useState<Hls | null>(null)
  const isHls = source.mimeType === HLS_MIME_TYPE
  const useHlsJs = isHls && Hls.isSupported()

  const callbacksRef = React.useRef({ hasExpired, onExpired, onError })
  callbacksRef.current = { hasExpired, onExpired, onError }
  const sourceRef = React.useRef(source)
  sourceRef.current = source

  React.useEffect(() => {
    if (!isHls || !video || !video.isConnected) {
      setHls(null)
      return
    }
    if (!useHlsJs) {
      setHls(null)
      if (!supportsNativeHls()) {
        callbacksRef.current.onError('unsupported')
      }
      return
    }

    const instance = new Hls()
    const handleHlsError = (_event: string, data: ErrorData) => {
      const status = data.response?.code
      const {
        hasExpired: checkExpired,
        onExpired: refresh,
        onError: fail,
      } = callbacksRef.current
      if (
        data.type === Hls.ErrorTypes.NETWORK_ERROR &&
        (status === 401 || status === 403 || checkExpired(sourceRef.current)) &&
        refresh()
      ) {
        return
      }
      if (!data.fatal) {
        return
      }
      fail(data.type === Hls.ErrorTypes.MEDIA_ERROR ? 'unsupported' : 'failed')
    }

    instance.on(Hls.Events.ERROR, handleHlsError)
    instance.loadSource(source.url)
    instance.attachMedia(video)
    setHls(instance)

    return () => {
      instance.off(Hls.Events.ERROR, handleHlsError)
      instance.destroy()
      setHls(null)
    }
  }, [useHlsJs, video, source.url, attempt])

  return { hls, useHlsJs }
}
