import * as React from 'react'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError, createClient } from '@connectrpc/connect'
import {
  CinemaService,
  type GetPlaybackResponse,
  type PlayableRef,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  RelayPlaybackState,
  RelayStreamFormat,
  type GetRelayPlaybackResponse,
  type SourceTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Spinner } from '@lumavault/ui/components/ui/spinner'
import { useMutation, useQuery, useTransport } from '@lumavault/ui/rpc'
import { detectPlaybackCapabilities } from '#/components/player/capabilities'
import { usePlayNowReport } from '#/components/player/play-now-report'
import {
  Player,
  type PlayerSource,
  type RefreshedPlayback,
} from '#/components/player/player'
import type { NowPlaying } from '#/components/player/player-controls'
import {
  PlayerBackButton,
  PlayerMessage,
} from '#/components/player/player-message'
import { toRefreshedPlayback } from '#/components/player/watch-player'
import { RELAY_PLAYBACK_REFRESH_MS } from '#/components/sources/constants'
import { useCachedCatalogResult } from '#/components/sources/discover'
import {
  RequestProgress,
  type JobProgress,
} from '#/components/sources/request-progress'
import { episodeCode } from '#/lib/format'

function toPlayerSource(
  response: GetRelayPlaybackResponse,
): PlayerSource | undefined {
  const stream = response.stream
  if (response.state !== RelayPlaybackState.READY || !stream) {
    return undefined
  }
  return {
    url: stream.url,
    expiresAt: stream.expiresAt ? timestampDate(stream.expiresAt) : undefined,
    format: stream.format === RelayStreamFormat.HLS ? 'hls' : 'file',
  }
}

// Title from the cached Discover search, when the viewer came from there.
function useNowPlaying(target: SourceTarget): NowPlaying | undefined {
  const { case: kind, value } = target.target
  const result = useCachedCatalogResult(
    kind === 'episode' ? 'series' : 'movie',
    kind === 'episode' ? value.tmdbSeriesId : (value ?? Number.NaN),
  )
  if (!result) {
    return undefined
  }
  return kind === 'episode'
    ? {
        title: result.title,
        detail: episodeCode(value.seasonNumber, value.episodeNumber),
      }
    : { title: result.title }
}

function PreparingScreen({
  still,
  progress,
}: {
  still: boolean
  progress?: JobProgress
}) {
  return (
    <main className="relative flex min-h-svh flex-col items-center justify-center gap-4 bg-black">
      <PlayerBackButton className="absolute top-4 left-4" />
      <Spinner aria-hidden className="size-10 text-white" />
      <p role="status" className="text-base text-white/90">
        {still ? 'Still preparing' : 'Preparing'}
      </p>
      {progress ? (
        <RequestProgress progress={progress} className="text-white/70" />
      ) : null}
    </main>
  )
}

// Waits until a Play now or Wait for quality title can be watched, then plays it, saving progress to its library
// title. Once the download is stored, it moves to the library copy at the same position.
export function RelayWatch({ target }: { target: SourceTarget }) {
  const transport = useTransport()
  const client = createClient(CinemaSourcesService, transport)
  const cinema = createClient(CinemaService, transport)
  const [capabilities] = React.useState(detectPlaybackCapabilities)
  // The relay stops answering once the job is stored, so the library title is kept from its replies.
  const libraryTargetRef = React.useRef<PlayableRef | undefined>(undefined)
  const storedRef = React.useRef(false)
  const [library, setLibrary] = React.useState<GetPlaybackResponse | null>(null)
  const nowPlaying = useNowPlaying(target)
  const timings = usePlayNowReport(target)
  const playback = useQuery(
    CinemaSourcesService.method.getRelayPlayback,
    { target },
    {
      // Once a link arrives it stays put; the player asks for fresh ones itself.
      staleTime: Infinity,
      gcTime: 0,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchInterval: (query) =>
        query.state.data && !toPlayerSource(query.state.data)
          ? RELAY_PLAYBACK_REFRESH_MS
          : false,
    },
  )
  const { mutate: reportProgress } = useMutation(
    CinemaService.method.reportProgress,
  )

  if (playback.isPending) {
    return <PreparingScreen still={false} />
  }
  if (!playback.data) {
    if (ConnectError.from(playback.error).code === Code.NotFound) {
      return (
        <PlayerMessage
          title="This title isn't ready to play."
          description="Request it again from Discover to watch it."
        />
      )
    }
    return (
      <PlayerMessage
        title="Something went wrong playing this title."
        onRetry={() => void playback.refetch()}
      />
    )
  }

  const source = toPlayerSource(playback.data)
  if (!source) {
    return (
      <PreparingScreen
        still={playback.data.state === RelayPlaybackState.STILL_PREPARING}
        progress={playback.data}
      />
    )
  }

  libraryTargetRef.current ??= playback.data.libraryTarget

  const refreshPlayback = async (): Promise<RefreshedPlayback> => {
    if (!storedRef.current) {
      try {
        const response = await client.getRelayPlayback({ target })
        libraryTargetRef.current ??= response.libraryTarget
        const fresh = toPlayerSource(response)
        if (!fresh) {
          throw new Error('relay link not ready')
        }
        return { sources: [fresh], subtitles: response.subtitles }
      } catch (err) {
        if (
          !libraryTargetRef.current ||
          ConnectError.from(err).code !== Code.NotFound
        ) {
          throw err
        }
      }
    }
    const response = await cinema.getPlayback({
      target: libraryTargetRef.current,
      capabilities,
    })
    const fresh = toRefreshedPlayback(response)
    storedRef.current = true
    setLibrary(response)
    return fresh
  }

  const checkFile = async () => {
    const libraryTarget = libraryTargetRef.current
    if (!libraryTarget) {
      return ''
    }
    const { mediaFileId } = await cinema.getPlaybackFile({
      target: libraryTarget,
    })
    // The next link comes from the library once the download is stored.
    storedRef.current ||= mediaFileId !== ''
    return mediaFileId
  }

  return (
    <Player
      relay={!library}
      initialSources={[source]}
      initialSubtitles={playback.data.subtitles}
      originalLanguage={library?.originalLanguage}
      resumePositionMs={0n}
      nowPlaying={nowPlaying}
      timings={library ? undefined : timings}
      onReportProgress={(report) => {
        const libraryTarget = libraryTargetRef.current
        if (libraryTarget) {
          reportProgress({ target: libraryTarget, ...report })
        }
      }}
      onRefreshPlayback={refreshPlayback}
      onCheckFile={checkFile}
      onCheckWaiting={
        library
          ? undefined
          : async () =>
              (await client.getRelayPlayback({ target })).state ===
              RelayPlaybackState.STILL_PREPARING
      }
    />
  )
}
