import * as React from 'react'
import type {
  AudioTrack,
  Episode,
  QualityTier,
  SubtitleTrack,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Spinner } from '@lumavault/ui/components/ui/spinner'
import { cn } from '@lumavault/ui/lib/utils'
import { useMediaQuery } from '#/lib/media-query'

import { CaptionOverlay } from './caption-overlay'
import {
  MEDIA_ERR_DECODE,
  MEDIA_ERR_SRC_NOT_SUPPORTED,
  PROGRESS_REPORT_INTERVAL_MS,
  QUALITY_NOTICE_MS,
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
import { QualityMenu, type QualityChoice } from './quality-menu'
import { loadQualityCap, saveQualityCap, tierOfSize } from './quality-prefs'
import {
  fileAudioLanguage,
  isForeignAudio,
  useAudioTracks,
} from './use-audio-tracks'
import { fileTrackChoices, useFileSubtitles } from './use-file-subtitles'
import { useFileWatch } from './use-file-watch'
import { useHls, type HlsFailure } from './use-hls'
import { useHlsSubtitles } from './use-hls-subtitles'
import { useMediaState } from './use-media-state'
import {
  usePlaybackTimings,
  type PlaybackTimingsListener,
} from './use-playback-timings'
import { useStillPreparing } from './use-still-preparing'
import { useSubtitles } from './use-subtitles'

export interface ProgressReport {
  positionMs: bigint
  durationMs: bigint
}

// A stream link: a file the browser plays with byte ranges, or an HLS playlist.
export interface PlayerSource {
  url: string
  // When the link stops working. A missing time counts as already expired.
  expiresAt?: Date
  format: 'file' | 'hls'
  // The playlist an Apple TV loads when AirPlay starts, if not the same one.
  airplayUrl?: string
}

export interface RefreshedPlayback {
  // Best source first; an HLS playlist may be followed by its file as a fallback.
  sources: PlayerSource[]
  // Signed WebVTT links, which only MP4 file playback reads. LUM-495 removes them.
  subtitles?: SubtitleTrack[]
  // Audio tracks of the stored file, when the link points at one.
  audioTracks?: AudioTrack[]
  // Qualities the viewer can pick from, highest first; unset while a title is still downloading.
  qualityTiers?: QualityTier[]
  // The stored file the link points at; unset for a link to a title still downloading.
  fileId?: string
}

interface PlayerProps {
  initialSources: PlayerSource[]
  // Signed WebVTT links, which only MP4 file playback reads. LUM-495 removes them.
  initialSubtitles?: SubtitleTrack[]
  initialAudioTracks?: AudioTrack[]
  initialQualityTiers?: QualityTier[]
  // ISO 639-1 code of the title's original language, empty when unknown.
  originalLanguage?: string
  // Movie or series an audio switch is remembered for; empty remembers nothing.
  titleKey?: string
  resumePositionMs: bigint
  onReportProgress: (report: ProgressReport) => void
  // Asks the server for fresh stream links up to a quality, rejecting when none is available.
  onRefreshPlayback: (maxQuality: QualityTier) => Promise<RefreshedPlayback>
  nowPlaying?: NowPlaying
  nextEpisode?: Episode
  onPlayNext?: () => void
  // The link points at a title that is still downloading. Any stream error then asks for a
  // new link, and the seek bar shows no frame previews, which would fetch far-off parts first.
  relay?: boolean
  // Called while the video waits for data; resolves true to show "Still preparing".
  onCheckWaiting?: () => Promise<boolean>
  // Told about the first frame and each buffering spell; only Play now viewings pass one.
  timings?: PlaybackTimingsListener
  // The stored file the first link points at, empty when it points at a title still downloading.
  fileId?: string
  // Resolves the stored file the title plays now, empty when none. While playing, the player
  // asks every minute and moves to a new file at the same position.
  onCheckFile?: () => Promise<string>
}

// A file's tracks never reach the playlist subtitle hook.
const NO_TRACKS: SubtitleTrack[] = []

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

function hasExpired(source: PlayerSource): boolean {
  if (!source.expiresAt) {
    return true
  }
  return source.expiresAt.getTime() <= Date.now()
}

export function Player({
  initialSources,
  initialSubtitles,
  initialAudioTracks,
  initialQualityTiers,
  originalLanguage = '',
  titleKey = '',
  resumePositionMs,
  onReportProgress,
  onRefreshPlayback,
  nowPlaying,
  nextEpisode,
  onPlayNext,
  relay = false,
  onCheckWaiting,
  timings,
  fileId = '',
  onCheckFile,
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
  // HLS previews decode keyframes from the I-frame playlist; a file keeps its hidden-video preview.
  const previewSource = relay
    ? undefined
    : { url: source.url, format: source.format }
  // Bumped on every reload so the video element starts over, even with the same link.
  const [attempt, setAttempt] = React.useState(0)
  const [failure, setFailure] = React.useState<PlayerFailure | null>(null)
  const [recovering, setRecovering] = React.useState(false)
  const [protoAudioTracks, setProtoAudioTracks] = React.useState(
    initialAudioTracks ?? [],
  )
  const fileIdRef = React.useRef(fileId)
  const [qualityTiers, setQualityTiers] = React.useState(
    initialQualityTiers ?? [],
  )
  const [qualityCap, setQualityCap] = React.useState(loadQualityCap)
  // The cap the current stream was asked for, which a failed change goes back to.
  const playingCapRef = React.useRef(qualityCap)
  // The cap remembered on this device, which follows only once a stream shows a frame. A quality
  // that cannot play is then not asked for again on every visit.
  const savedCapRef = React.useRef(qualityCap)
  const qualityPickRef = React.useRef(0)
  const [notice, setNotice] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (notice === null) {
      return
    }
    const timeout = window.setTimeout(() => setNotice(null), QUALITY_NOTICE_MS)
    return () => window.clearTimeout(timeout)
  }, [notice])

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
  usePlaybackTimings(video, timings)
  const waitingForData = state.waiting && !state.paused
  const stillPreparing = useStillPreparing(waitingForData, onCheckWaiting)
  // Touch screens use the browser's controls, which handle taps and full screen natively.
  const nativeControls = useMediaQuery(TOUCH_ONLY_QUERY)
  const controls = useControlsVisibility(state.paused)
  const fileLanguage = fileAudioLanguage(protoAudioTracks, originalLanguage)
  // Updated once the audio tracks load or the viewer switches, so subtitles can follow.
  const [audioLanguage, setAudioLanguage] = React.useState(fileLanguage)
  const subtitles = useSubtitles({
    foreignAudio: isForeignAudio(audioLanguage),
  })
  // MP4 file playback only, down to the file subtitles hook: LUM-495 deletes it.
  const [fileSubtitles, setFileSubtitles] = React.useState(
    initialSubtitles ?? [],
  )
  const refreshFileSubtitles = React.useCallback(async () => {
    const fresh = await onRefreshPlayback(qualityCap)
    return fresh.subtitles ?? []
  }, [onRefreshPlayback, qualityCap])
  const playsFile = source.format === 'file'
  const { replaceTracks } = subtitles
  React.useEffect(() => {
    if (playsFile) {
      replaceTracks(fileTrackChoices(fileSubtitles))
    }
  }, [playsFile, fileSubtitles, replaceTracks])
  const fileCues = useFileSubtitles({
    enabled: playsFile,
    tracks: fileSubtitles,
    activeTrackId: subtitles.activeTrackId,
    nativeControls,
    video,
    currentTime: state.currentTime,
    onRefreshSubtitles: refreshFileSubtitles,
    onRefreshedTracks: setFileSubtitles,
    onSelectTrack: subtitles.selectTrack,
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
    const current = videoRef.current
    // A stream replaced before it loaded still has the browser's defaults, not these settings.
    if (current && (readyRef.current || !settingsRef.current)) {
      settingsRef.current = {
        volume: current.volume,
        muted: current.muted,
        rate: current.playbackRate,
      }
    }
    readyRef.current = false
    if (positionRef.current) {
      startAtSecondsRef.current = positionRef.current.positionMs / 1000
    }
  }

  // Loads fresh links. Moving from one stored file to another is a better copy swapped in.
  const applyFresh = (fresh: RefreshedPlayback, cap: QualityTier) => {
    playingCapRef.current = cap
    const previous = fileIdRef.current
    if (fresh.fileId !== undefined) {
      fileIdRef.current = fresh.fileId
    }
    setSources(fresh.sources)
    if (fresh.subtitles) {
      setFileSubtitles(fresh.subtitles)
    }
    if (fresh.audioTracks) {
      setProtoAudioTracks(fresh.audioTracks)
    }
    if (fresh.qualityTiers) {
      setQualityTiers(fresh.qualityTiers)
    }
    setAttempt((value) => value + 1)
    if (previous !== '' && fresh.fileId && fresh.fileId !== previous) {
      setNotice('Quality upgraded')
    }
  }

  const reload = async () => {
    rememberPlayback()
    setFailure(null)
    setRecovering(true)
    try {
      applyFresh(await onRefreshPlayback(qualityCap), qualityCap)
    } catch {
      setFailure('failed')
    } finally {
      setRecovering(false)
    }
  }

  // Moves to the title's new stored file, leaving the current stream playing if that fails.
  const switchFile = async () => {
    let fresh: RefreshedPlayback
    try {
      fresh = await onRefreshPlayback(qualityCap)
    } catch {
      return
    }
    if (fresh.fileId === undefined || fresh.fileId === fileIdRef.current) {
      return
    }
    rememberPlayback()
    applyFresh(fresh, qualityCap)
  }

  // Reloads at the same position from a playlist for the new cap. The current stream plays on
  // until the link arrives, and stays if none does. Only the latest pick counts.
  const changeQuality = async (cap: QualityTier) => {
    // The menu also reports a click on the choice already made, and one left open during a
    // reload still takes clicks.
    if (cap === qualityCap || recovering) {
      return
    }
    qualityPickRef.current += 1
    const pick = qualityPickRef.current
    setQualityCap(cap)
    let fresh: RefreshedPlayback
    try {
      fresh = await onRefreshPlayback(cap)
    } catch {
      if (pick === qualityPickRef.current) {
        setQualityCap(playingCapRef.current)
        setNotice("Couldn't change the quality")
      }
      return
    }
    if (pick === qualityPickRef.current) {
      rememberPlayback()
      // The old stream may have failed for good while the link was on its way.
      setFailure(null)
      applyFresh(fresh, cap)
    }
  }

  useFileWatch({
    check: onCheckFile,
    fileIdRef,
    shouldCheck: () => readyRef.current && wantsPlayRef.current,
    onChange: () => void switchFile(),
  })

  const handleLoadedMetadata = (
    event: React.SyntheticEvent<HTMLVideoElement>,
  ) => {
    const video = event.currentTarget
    // Some browsers play only the audio of a video track they cannot decode, such as HEVC.
    // Skip this check for HLS (which emits loadedmetadata before decoding the first video
    // frame) and while AirPlaying (Safari may report 0x0 locally during handoff).
    if (
      source.format !== 'hls' &&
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

  const handleLoadedData = () => {
    if (savedCapRef.current !== playingCapRef.current) {
      savedCapRef.current = playingCapRef.current
      saveQualityCap(playingCapRef.current)
    }
  }

  // An HLS playlist that fails falls back to its file, if any, before showing an error.
  const fallBackToFile = (): boolean => {
    const files = sources.filter((s) => s.format === 'file')
    if (source.format !== 'hls' || files.length === 0) {
      return false
    }
    rememberPlayback()
    setSources(files)
    setAttempt((value) => value + 1)
    return true
  }

  // Fetches a new link once and resumes at the same time, if the link may be what failed.
  const handleStreamFailure = (failure: PlayerFailure, rejected = false) => {
    if (!refreshedRef.current && (relay || rejected || hasExpired(source))) {
      refreshedRef.current = true
      void reload()
      return
    }
    if (fallBackToFile()) {
      return
    }
    // The error screen removes the video, and a quality picked just before may still load.
    rememberPlayback()
    setFailure(failure)
  }

  // Subtitle links expire with the stream, so a refused one refreshes the stream once it has
  // expired. Refusing a link that has not expired would refresh again on every load.
  const refreshExpiredSubtitles = () => {
    if (!refreshedRef.current && hasExpired(source)) {
      refreshedRef.current = true
      void reload()
    }
  }

  const handleError = (event: React.SyntheticEvent<HTMLVideoElement>) => {
    const code = event.currentTarget.error?.code
    const cannotDecode =
      code === MEDIA_ERR_SRC_NOT_SUPPORTED || code === MEDIA_ERR_DECODE
    handleStreamFailure(cannotDecode ? 'unsupported' : 'failed')
  }

  const { hls, useNative: useNativeHls } = useHls(
    video,
    source.format === 'hls' ? source.url : undefined,
    source.airplayUrl,
    (hlsFailure: HlsFailure) => {
      if (hlsFailure === 'subtitles-rejected') {
        refreshExpiredSubtitles()
      } else if (hlsFailure !== 'unsupported') {
        handleStreamFailure('failed', hlsFailure === 'rejected')
      } else if (!fallBackToFile()) {
        setFailure('unsupported')
      }
    },
    (instance) => hlsSubtitles.chooseBeforeLoad(instance),
    () => hlsSubtitles.trackDropped(),
  )
  const playWithHlsJs = source.format === 'hls' && !useNativeHls
  // Starting AirPlay makes Safari play the native alternative source, and hls.js detaches itself.
  // When AirPlay ends, a fresh video element and hls.js pick up at the same position.
  const wasAirPlayingRef = React.useRef(false)
  React.useEffect(() => {
    if (wasAirPlayingRef.current && !state.airplaying && hls?.media === null) {
      rememberPlayback()
      setAttempt((value) => value + 1)
    }
    wasAirPlayingRef.current = state.airplaying
  }, [state.airplaying, hls])
  const audioTracks = useAudioTracks({
    video,
    hls,
    protoTracks: protoAudioTracks,
    sourceKey: `${source.url}:${attempt}`,
    titleKey,
    originalLanguage,
  })
  const playingLanguage =
    audioTracks.tracks.find((track) => track.index === audioTracks.activeIndex)
      ?.language || fileLanguage
  React.useEffect(() => {
    setAudioLanguage(playingLanguage)
  }, [playingLanguage])
  const hlsSubtitles = useHlsSubtitles({
    video,
    hls,
    nativeHls: source.format === 'hls' && useNativeHls,
    tracks: playsFile ? NO_TRACKS : subtitles.tracks,
    activeTrackId: subtitles.activeTrackId,
    showNative: nativeControls,
    airplaying: state.airplaying,
    onTracks: subtitles.replaceTracks,
    onSelectTrack: subtitles.selectTrack,
  })

  if (failure === 'unsupported') {
    return (
      <PlayerMessage
        title="Your browser can't play this file."
        description="Try Safari."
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

  const quality: QualityChoice = {
    tiers: qualityTiers,
    cap: qualityCap,
    playing: tierOfSize(state.videoWidth, state.videoHeight),
    disabled: recovering,
    onSelect: (cap) => void changeQuality(cap),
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
        src={playWithHlsJs ? undefined : source.url}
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
        onLoadedData={handleLoadedData}
        onTimeUpdate={(event) => capture(event.currentTarget)}
        onPlay={() => {
          wantsPlayRef.current = true
        }}
        onPause={(event) => {
          wantsPlayRef.current = false
          capture(event.currentTarget)
          report()
        }}
        onError={playWithHlsJs ? undefined : handleError}
      >
        {nativeControls && playsFile
          ? fileCues.nativeTracks.map((track) => (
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
          cues={playsFile ? fileCues.activeCues : hlsSubtitles.activeCues}
          controlsVisible={controls.visible}
        />
      ) : null}
      {recovering || waitingForData ? (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-4">
          <Spinner className="size-10 text-white" />
          {stillPreparing ? (
            <p role="status" className="text-base text-white/90">
              Still preparing
            </p>
          ) : null}
        </div>
      ) : null}
      {notice !== null ? (
        <p
          role="status"
          className="pointer-events-none absolute top-6 left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-4 py-2 text-sm text-white"
        >
          {notice}
        </p>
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
            <QualityMenu
              quality={quality}
              side="bottom"
              align="start"
              triggerClassName="size-9 bg-black/40 [&_svg:not([class*=size-])]:size-5"
            />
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
          previewSource={previewSource}
          audioTracks={audioTracks}
          nowPlaying={nowPlaying}
          visible={controls.visible}
          onHoverChange={controls.setHovering}
          onMenuOpenChange={controls.setMenuOpen}
          onPlayNext={next ? onPlayNext : undefined}
          subtitleTracks={subtitles.tracks}
          activeSubtitleTrackId={subtitles.activeTrackId}
          onSelectSubtitleTrack={subtitles.selectTrack}
          quality={quality}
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
