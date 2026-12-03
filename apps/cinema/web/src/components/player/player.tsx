import * as React from 'react'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import type {
  AudioTrack,
  Episode,
  PlaybackSource,
  SubtitleTrack,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Spinner } from '@lumavault/ui/components/ui/spinner'
import { cn } from '@lumavault/ui/lib/utils'
import { useMediaQuery } from '#/lib/media-query'

import { CaptionOverlay } from './caption-overlay'
import {
  CONTAINER_PROBES,
  HLS_MIME_TYPE,
  MEDIA_ERR_DECODE,
  MEDIA_ERR_SRC_NOT_SUPPORTED,
  PROGRESS_REPORT_INTERVAL_MS,
  TOUCH_ONLY_QUERY,
} from './constants'
import {
  isAirPlaying,
  toggleFullscreen,
  togglePlay,
  usePlayerShortcuts,
} from './media-actions'
import { NextEpisodeCard, useNextEpisodePrompt } from './next-episode-card'
import {
  AirPlayButton,
  AudioMenu,
  PlayerControls,
  useControlsVisibility,
  type NowPlaying,
} from './player-controls'
import { PlayerBackButton, PlayerMessage } from './player-message'
import { useAudioTracks } from './use-audio-tracks'
import { useHls } from './use-hls'
import { useMediaState } from './use-media-state'
import { useSubtitles } from './use-subtitles'

export interface ProgressReport {
  positionMs: bigint
  durationMs: bigint
}

export interface RefreshedPlayback {
  sources: PlaybackSource[]
  subtitles: SubtitleTrack[]
}

interface PlayerProps {
  initialSources: PlaybackSource[]
  initialSubtitles: SubtitleTrack[]
  initialAudioTracks?: AudioTrack[]
  resumePositionMs: bigint
  onReportProgress: (report: ProgressReport) => void
  // Asks the server for fresh stream and subtitle links, rejecting when none is available.
  onRefreshPlayback: () => Promise<RefreshedPlayback>
  nowPlaying?: NowPlaying
  nextEpisode?: Episode
  onPlayNext?: () => void
}

type PlayerFailure = 'unsupported' | 'failed'

interface ViewerSettings {
  volume: number
  muted: boolean
  rate: number
}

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
  initialSources,
  initialSubtitles,
  initialAudioTracks,
  resumePositionMs,
  onReportProgress,
  onRefreshPlayback,
  nowPlaying,
  nextEpisode,
  onPlayNext,
}: PlayerProps) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null)
  const [video, setVideo] = React.useState<HTMLVideoElement | null>(null)
  const attachVideo = React.useCallback((element: HTMLVideoElement | null) => {
    videoRef.current = element
    setVideo(element)
  }, [])
  // Volume, mute, and speed carry over when a new stream link reloads the video.
  const settingsRef = React.useRef<ViewerSettings | null>(null)
  const [sources, setSources] = React.useState(initialSources)
  const source = sources[0]!
  const previewSrc =
    source.mimeType === CONTAINER_PROBES.hls
      ? sources.find((s) => s.mimeType !== CONTAINER_PROBES.hls)?.url
      : source.url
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

  const state = useMediaState(video)
  // Touch screens use the browser's controls, which handle taps and full screen natively.
  const nativeControls = useMediaQuery(TOUCH_ONLY_QUERY)
  const controls = useControlsVisibility(state.paused)
  const refreshSubtitleTracks = React.useCallback(async () => {
    const fresh = await onRefreshPlayback()
    return fresh.subtitles
  }, [onRefreshPlayback])
  const subtitles = useSubtitles({
    initialTracks: initialSubtitles,
    nativeControls,
    video,
    currentTime: state.currentTime,
    onRefreshSubtitles: refreshSubtitleTracks,
  })
  usePlayerShortcuts(
    video,
    controls.poke,
    !nativeControls && subtitles.tracks.length > 0
      ? subtitles.toggle
      : undefined,
  )
  const next = nextEpisode && onPlayNext ? nextEpisode : undefined
  const nextPrompt = useNextEpisodePrompt(state, next !== undefined, () =>
    onPlayNext?.(),
  )

  // Keeps position and viewer settings so the next load picks up where this one stopped.
  const rememberPlayback = () => {
    readyRef.current = false
    const current = videoRef.current
    if (current) {
      settingsRef.current = {
        volume: current.volume,
        muted: current.muted,
        rate: current.playbackRate,
      }
    }
    if (positionRef.current) {
      startAtSecondsRef.current = positionRef.current.positionMs / 1000
    }
  }

  const reload = async () => {
    rememberPlayback()
    setFailure(null)
    setRecovering(true)
    try {
      const fresh = await onRefreshPlayback()
      setSources(fresh.sources)
      subtitles.replaceTracks(fresh.subtitles)
      setAttempt((value) => value + 1)
    } catch {
      setFailure('failed')
    } finally {
      setRecovering(false)
    }
  }

  // An HLS stream that fails falls back to the progressive file before showing an error.
  const fail = (kind: PlayerFailure) => {
    const fallback = sources.filter((s) => s.mimeType !== CONTAINER_PROBES.hls)
    if (source.mimeType === CONTAINER_PROBES.hls && fallback.length > 0) {
      rememberPlayback()
      setSources(fallback)
      setAttempt((value) => value + 1)
      return
    }
    setFailure(kind)
  }

  const { hls, useHlsJs } = useHls({
    video,
    source,
    attempt,
    hasExpired,
    onExpired: () => {
      if (refreshedRef.current) {
        return false
      }
      refreshedRef.current = true
      void reload()
      return true
    },
    onError: fail,
  })
  const audioTracks = useAudioTracks({
    video,
    hls,
    protoTracks: initialAudioTracks ?? [],
    sourceKey: `${source.url}:${attempt}`,
  })

  const handleLoadedMetadata = (
    event: React.SyntheticEvent<HTMLVideoElement>,
  ) => {
    const video = event.currentTarget
    // Some browsers play only the audio of a video track they cannot decode, such as HEVC.
    // Skip this check for HLS (which emits loadedmetadata before decoding the first video
    // frame) and while AirPlaying (Safari may report 0x0 locally during handoff).
    if (
      source.mimeType !== HLS_MIME_TYPE &&
      video.videoWidth === 0 &&
      !isAirPlaying(video)
    ) {
      setFailure('unsupported')
      return
    }
    if (startAtSecondsRef.current > 0) {
      video.currentTime = startAtSecondsRef.current
    }
    if (settingsRef.current) {
      video.volume = settingsRef.current.volume
      video.muted = settingsRef.current.muted
      video.playbackRate = settingsRef.current.rate
    }
    readyRef.current = true
    // The link works again, so a later expiry may refresh it once more.
    refreshedRef.current = false
    capture(video)
    if (wantsPlayRef.current) {
      // The browser may block autoplay; the play button still works.
      video.play().catch(() => {})
    }
  }

  const handleError = (event: React.SyntheticEvent<HTMLVideoElement>) => {
    if (useHlsJs) {
      // hls.js owns fatal media/network errors and ignores transient detachMedia resets.
      return
    }
    if (!refreshedRef.current && hasExpired(source)) {
      refreshedRef.current = true
      void reload()
      return
    }
    const code = event.currentTarget.error?.code
    const cannotDecode =
      code === MEDIA_ERR_SRC_NOT_SUPPORTED || code === MEDIA_ERR_DECODE
    fail(cannotDecode ? 'unsupported' : 'failed')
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

  const heading = nowPlaying
    ? [nowPlaying.title, nowPlaying.detail].filter(Boolean).join(' ')
    : 'Player'

  return (
    <main
      className={cn(
        'relative h-svh w-full overflow-hidden bg-black',
        !nativeControls && !controls.visible && 'cursor-none',
      )}
      onPointerMove={nativeControls ? undefined : controls.poke}
    >
      <h1 className="sr-only">{heading}</h1>
      <video
        key={attempt}
        ref={attachVideo}
        src={useHlsJs ? undefined : source.url}
        playsInline
        controls={nativeControls}
        preload="auto"
        {...{ 'x-webkit-airplay': 'allow' }}
        className="size-full object-contain"
        onClick={
          nativeControls
            ? undefined
            : (event) => togglePlay(event.currentTarget)
        }
        onDoubleClick={nativeControls ? undefined : toggleFullscreen}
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
        onError={useHlsJs ? undefined : handleError}
      >
        {nativeControls
          ? subtitles.nativeTracks.map((track) => (
              <track
                key={track.id}
                data-track-id={track.id}
                kind="subtitles"
                src={track.src}
                srcLang={track.srcLang}
                label={track.label}
                default={track.isDefault}
              />
            ))
          : null}
      </video>
      {!nativeControls ? (
        <CaptionOverlay
          cues={subtitles.activeCues}
          controlsVisible={controls.visible}
        />
      ) : null}
      {recovering || (state.waiting && !state.paused) ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <Spinner className="size-10 text-white" />
        </div>
      ) : null}
      {nativeControls ? (
        <>
          <div className="absolute top-4 left-4 flex items-center gap-2">
            <PlayerBackButton className="bg-black/40" />
            {hls !== null && audioTracks.tracks.length >= 2 ? (
              <AudioMenu
                tracks={audioTracks.tracks}
                activeIndex={audioTracks.activeIndex}
                onSelect={audioTracks.selectTrack}
                side="bottom"
                align="start"
                triggerClassName="size-9 bg-black/40 [&_svg:not([class*=size-])]:size-5"
              />
            ) : null}
          </div>
          {video && state.airplayAvailable ? (
            <AirPlayButton
              video={video}
              active={state.airplaying}
              className="absolute top-4 right-4 bg-black/40"
            />
          ) : null}
        </>
      ) : video ? (
        <PlayerControls
          video={video}
          state={state}
          previewSrc={previewSrc}
          audioTracks={audioTracks}
          nowPlaying={nowPlaying}
          visible={controls.visible}
          onHoverChange={controls.setHovering}
          onMenuOpenChange={controls.setMenuOpen}
          onPlayNext={next ? onPlayNext : undefined}
          subtitleTracks={subtitles.tracks}
          activeSubtitleTrackId={subtitles.activeTrackId}
          onSelectSubtitleTrack={subtitles.selectTrack}
        />
      ) : null}
      {next && nextPrompt.show ? (
        <div className="absolute right-6 bottom-32">
          <NextEpisodeCard
            episode={next}
            secondsLeft={nextPrompt.secondsLeft}
            onPlay={() => onPlayNext?.()}
            onDismiss={nextPrompt.dismiss}
          />
        </div>
      ) : null}
    </main>
  )
}
