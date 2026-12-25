import * as React from 'react'

import {
  drawFragment,
  fragmentAt,
  loadIFrameSource,
  type IFrameSource,
} from './iframe-preview'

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

// Shows the keyframe of the fragment under a hovered time, read from the HLS master's I-frame
// playlist, one fetch and decode at a time, the latest hover running next. Shows nothing without
// a master link, or where WebCodecs or the codec is missing.
export function useFramePreview(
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
