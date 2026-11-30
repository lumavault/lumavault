import * as React from 'react'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import type { PlaybackSource } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Spinner } from '@lumavault/ui/components/ui/spinner'

import {
  MEDIA_ERR_DECODE,
  MEDIA_ERR_SRC_NOT_SUPPORTED,
  PROGRESS_REPORT_INTERVAL_MS,
} from './constants'
import { PlayerBackButton, PlayerMessage } from './player-message'

export interface ProgressReport {
  positionMs: bigint
  durationMs: bigint
}

interface PlayerProps {
  initialSource: PlaybackSource
  resumePositionMs: bigint
  onReportProgress: (report: ProgressReport) => void
  // Asks the server for a fresh stream link, rejecting when none is available.
  onRefreshSource: () => Promise<PlaybackSource>
}

type PlayerFailure = 'unsupported' | 'failed'

interface Position {
  positionMs: number
  durationMs: number
}

function hasExpired(source: PlaybackSource): boolean {
  if (!source.expiresAt) {
    return true
  }
  return timestampDate(source.expiresAt).getTime() <= Date.now()
}

export function Player({
  initialSource,
  resumePositionMs,
  onReportProgress,
  onRefreshSource,
}: PlayerProps) {
  const videoRef = React.useRef<HTMLVideoElement>(null)
  const [source, setSource] = React.useState(initialSource)
  // Bumped on every reload so the video element starts over, even with the same link.
  const [attempt, setAttempt] = React.useState(0)
  const [failure, setFailure] = React.useState<PlayerFailure | null>(null)
  const [recovering, setRecovering] = React.useState(false)

  // Where playback continues once the current stream's metadata loads.
  const startAtSecondsRef = React.useRef(Number(resumePositionMs) / 1000)
  const wantsPlayRef = React.useRef(true)
  // False until the start position is applied, so a fresh load never overwrites saved progress.
  const readyRef = React.useRef(false)
  const refreshedRef = React.useRef(false)
  const positionRef = React.useRef<Position | null>(null)
  const onReportRef = React.useRef(onReportProgress)
  onReportRef.current = onReportProgress

  const capture = React.useCallback((video: HTMLVideoElement) => {
    if (!readyRef.current || !Number.isFinite(video.duration)) {
      return
    }
    positionRef.current = {
      positionMs: video.currentTime * 1000,
      durationMs: video.duration * 1000,
    }
  }, [])

  const report = React.useCallback(() => {
    const position = positionRef.current
    if (!position) {
      return
    }
    onReportRef.current({
      positionMs: BigInt(Math.round(position.positionMs)),
      durationMs: BigInt(Math.round(position.durationMs)),
    })
  }, [])

  React.useEffect(() => {
    const interval = window.setInterval(() => {
      const video = videoRef.current
      if (video && readyRef.current && wantsPlayRef.current) {
        capture(video)
        report()
      }
    }, PROGRESS_REPORT_INTERVAL_MS)
    window.addEventListener('pagehide', report)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('pagehide', report)
      report()
    }
  }, [capture, report])

  const reload = async () => {
    readyRef.current = false
    if (positionRef.current) {
      startAtSecondsRef.current = positionRef.current.positionMs / 1000
    }
    setFailure(null)
    setRecovering(true)
    try {
      const fresh = await onRefreshSource()
      setSource(fresh)
      setAttempt((value) => value + 1)
    } catch {
      setFailure('failed')
    } finally {
      setRecovering(false)
    }
  }

  const handleLoadedMetadata = (
    event: React.SyntheticEvent<HTMLVideoElement>,
  ) => {
    const video = event.currentTarget
    // Some browsers play only the audio of a video track they cannot decode, such as HEVC.
    if (video.videoWidth === 0) {
      setFailure('unsupported')
      return
    }
    if (startAtSecondsRef.current > 0) {
      video.currentTime = startAtSecondsRef.current
    }
    readyRef.current = true
    // The link works again, so a later expiry may refresh it once more.
    refreshedRef.current = false
    capture(video)
    if (wantsPlayRef.current) {
      // The browser may block autoplay; the native controls still offer play.
      video.play().catch(() => {})
    }
  }

  const handleError = (event: React.SyntheticEvent<HTMLVideoElement>) => {
    if (!refreshedRef.current && hasExpired(source)) {
      refreshedRef.current = true
      void reload()
      return
    }
    const code = event.currentTarget.error?.code
    const cannotDecode =
      code === MEDIA_ERR_SRC_NOT_SUPPORTED || code === MEDIA_ERR_DECODE
    setFailure(cannotDecode ? 'unsupported' : 'failed')
  }

  if (failure === 'unsupported') {
    return (
      <PlayerMessage
        title="Your browser can't play this file."
        description="Try Safari, or download it from the title page."
      />
    )
  }
  if (failure === 'failed') {
    return (
      <PlayerMessage
        title="Something went wrong playing this title."
        onRetry={() => void reload()}
      />
    )
  }

  return (
    <main className="relative h-svh w-full overflow-hidden bg-black">
      <h1 className="sr-only">Player</h1>
      <video
        key={attempt}
        ref={videoRef}
        src={source.url}
        controls
        playsInline
        preload="auto"
        className="size-full object-contain"
        onLoadedMetadata={handleLoadedMetadata}
        onTimeUpdate={(event) => capture(event.currentTarget)}
        onPlay={() => {
          wantsPlayRef.current = true
        }}
        onPause={(event) => {
          wantsPlayRef.current = false
          capture(event.currentTarget)
          report()
        }}
        onError={handleError}
      />
      <PlayerBackButton className="absolute top-4 left-4" />
      {recovering ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <Spinner className="size-8 text-white" />
        </div>
      ) : null}
    </main>
  )
}
