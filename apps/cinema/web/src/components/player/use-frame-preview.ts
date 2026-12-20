import * as React from 'react'

import {
  drawFragment,
  fragmentAt,
  loadIFrameSource,
  type IFrameSource,
} from './iframe-preview'

// What the seek bar previews: a file seeks a hidden video, an HLS master decodes keyframes
// from its I-frame playlist.
export interface PreviewSource {
  url: string
  format: 'file' | 'hls'
}

export interface FramePreview {
  preview: (seconds: number) => void
  hasFrame: boolean
}

// Decoded previews kept per title, as canvas-sized images, oldest dropped first.
const FRAME_CACHE_SIZE = 50

interface IFrameState {
  url: string
  abort: AbortController
  // Loaded on the next hover while unset. Resolving null means this title shows no previews.
  source: Promise<IFrameSource | null> | null
  pending: number | null
  running: boolean
  frames: Map<number, ImageData>
}

// Shows the keyframe of the fragment under a hovered time, one fetch and decode at a time,
// the latest hover running next. Shows nothing where WebCodecs or the codec is missing.
function useIFramePreview(
  url: string | undefined,
  canvasRef: React.RefObject<HTMLCanvasElement | null>,
): FramePreview {
  const stateRef = React.useRef<IFrameState | null>(null)
  const [hasFrame, setHasFrame] = React.useState(false)

  React.useEffect(() => {
    return () => {
      stateRef.current?.abort.abort()
      stateRef.current = null
      setHasFrame(false)
    }
  }, [url])

  const showFragment = React.useCallback(
    async (state: IFrameState, source: IFrameSource, index: number) => {
      const canvas = canvasRef.current
      let image = state.frames.get(index)
      if (image) {
        state.frames.delete(index)
        canvas?.getContext('2d')?.putImageData(image, 0, 0)
      } else if (canvas) {
        image =
          (await drawFragment(source, index, canvas, state.abort.signal)) ??
          undefined
      }
      if (state.abort.signal.aborted) return
      if (!image) {
        setHasFrame(false)
        return
      }
      state.frames.set(index, image)
      if (state.frames.size > FRAME_CACHE_SIZE) {
        state.frames.delete(state.frames.keys().next().value!)
      }
      setHasFrame(true)
    },
    [canvasRef],
  )

  const run = React.useCallback(
    async (state: IFrameState) => {
      state.running = true
      try {
        while (state.pending !== null && !state.abort.signal.aborted) {
          const seconds = state.pending
          state.pending = null
          let source: IFrameSource | null
          try {
            source = await (state.source ??= loadIFrameSource(
              state.url,
              state.abort.signal,
            ))
          } catch {
            // A network or server error is retried on the next hover.
            state.source = null
            continue
          }
          if (!source) return
          try {
            await showFragment(
              state,
              source,
              fragmentAt(source.fragments, seconds),
            )
          } catch {
            // Hides the last frame, which is not the hovered time's.
            if (!state.abort.signal.aborted) setHasFrame(false)
          }
        }
      } finally {
        state.running = false
      }
    },
    [showFragment],
  )

  const preview = React.useCallback(
    (seconds: number) => {
      if (!url || typeof VideoDecoder === 'undefined') return
      let state = stateRef.current
      if (!state) {
        state = {
          url,
          abort: new AbortController(),
          source: null,
          pending: null,
          running: false,
          frames: new Map(),
        }
        stateRef.current = state
      }
      state.pending = seconds
      if (!state.running) {
        void run(state)
      }
    },
    [url, run],
  )

  return { preview, hasFrame }
}

// Draws the frame at a hovered time by seeking a hidden copy of the file, one seek at a time.
// Does nothing without a file.
function useFilePreview(
  src: string | undefined,
  canvasRef: React.RefObject<HTMLCanvasElement | null>,
): FramePreview {
  const videoRef = React.useRef<HTMLVideoElement | null>(null)
  const seekingRef = React.useRef(false)
  const pendingRef = React.useRef<number | null>(null)
  const [hasFrame, setHasFrame] = React.useState(false)

  React.useEffect(() => {
    return () => {
      const video = videoRef.current
      if (video) {
        video.removeAttribute('src')
        video.load()
      }
      videoRef.current = null
      seekingRef.current = false
      pendingRef.current = null
      setHasFrame(false)
    }
  }, [src])

  const seekNext = React.useCallback((video: HTMLVideoElement) => {
    const time = pendingRef.current
    if (time === null) {
      seekingRef.current = false
      return
    }
    pendingRef.current = null
    seekingRef.current = true
    // fastSeek lands on the nearest keyframe, which is much quicker on large files.
    if (typeof video.fastSeek === 'function') {
      video.fastSeek(time)
    } else {
      video.currentTime = time
    }
  }, [])

  const ensureVideo = React.useCallback(() => {
    if (videoRef.current || !src) {
      return videoRef.current
    }
    const video = document.createElement('video')
    video.muted = true
    video.preload = 'metadata'
    // Keep Safari from offering the hidden thumbnail video as an AirPlay target.
    video.disableRemotePlayback = true
    video.setAttribute('x-webkit-airplay', 'deny')
    video.src = src
    video.addEventListener('seeked', () => {
      const canvas = canvasRef.current
      const context = canvas?.getContext('2d')
      if (canvas && context && video.videoWidth > 0) {
        context.drawImage(video, 0, 0, canvas.width, canvas.height)
        setHasFrame(true)
      }
      seekNext(video)
    })
    video.addEventListener('loadedmetadata', () => seekNext(video))
    video.addEventListener('error', () => {
      seekingRef.current = false
      setHasFrame(false)
    })
    videoRef.current = video
    return video
  }, [src, canvasRef, seekNext])

  const preview = React.useCallback(
    (seconds: number) => {
      const video = ensureVideo()
      if (!video) {
        return
      }
      pendingRef.current = seconds
      if (
        !seekingRef.current &&
        video.readyState >= HTMLMediaElement.HAVE_METADATA
      ) {
        seekNext(video)
      }
    },
    [ensureVideo, seekNext],
  )

  return { preview, hasFrame }
}

// Previews the frame at a hovered time onto the canvas. Does nothing without a source.
export function useFramePreview(
  source: PreviewSource | undefined,
  canvasRef: React.RefObject<HTMLCanvasElement | null>,
): FramePreview {
  const file = useFilePreview(
    source?.format === 'file' ? source.url : undefined,
    canvasRef,
  )
  const iframes = useIFramePreview(
    source?.format === 'hls' ? source.url : undefined,
    canvasRef,
  )
  return source?.format === 'hls' ? iframes : file
}
