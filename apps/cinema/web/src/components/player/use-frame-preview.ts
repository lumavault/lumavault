import * as React from 'react'

// Draws the frame at a hovered time by seeking a hidden copy of the stream, one seek at a time.
// Does nothing without a stream.
export function useFramePreview(
  src: string | undefined,
  canvasRef: React.RefObject<HTMLCanvasElement | null>,
) {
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
