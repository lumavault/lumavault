import { timestampDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError, createClient } from '@connectrpc/connect'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  RelayPlaybackState,
  RelayStreamFormat,
  type GetRelayPlaybackResponse,
  type SourceTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Spinner } from '@lumavault/ui/components/ui/spinner'
import { useMutation, useQuery, useTransport } from '@lumavault/ui/rpc'
import { usePlayNowReport } from '#/components/player/play-now-report'
import { Player, type PlayerSource } from '#/components/player/player'
import type { NowPlaying } from '#/components/player/player-controls'
import {
  PlayerBackButton,
  PlayerMessage,
} from '#/components/player/player-message'
import { RELAY_PLAYBACK_REFRESH_MS } from '#/components/sources/constants'
import { useCachedCatalogResult } from '#/components/sources/discover'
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

function PreparingScreen({ still }: { still: boolean }) {
  return (
    <main className="relative flex min-h-svh flex-col items-center justify-center gap-4 bg-black">
      <PlayerBackButton className="absolute top-4 left-4" />
      <Spinner aria-hidden className="size-10 text-white" />
      <p role="status" className="text-base text-white/90">
        {still ? 'Still preparing' : 'Preparing'}
      </p>
    </main>
  )
}

// Waits until a Play now title can be watched, then plays it, saving progress to its library title.
export function RelayWatch({ target }: { target: SourceTarget }) {
  const transport = useTransport()
  const client = createClient(CinemaSourcesService, transport)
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
      />
    )
  }

  const libraryTarget = playback.data.libraryTarget
  return (
    <Player
      relay
      initialSources={[source]}
      initialSubtitles={playback.data.subtitles}
      resumePositionMs={0n}
      nowPlaying={nowPlaying}
      timings={timings}
      onReportProgress={(report) => {
        if (libraryTarget) {
          reportProgress({ target: libraryTarget, ...report })
        }
      }}
      onRefreshPlayback={async () => {
        const response = await client.getRelayPlayback({ target })
        const fresh = toPlayerSource(response)
        if (!fresh) {
          throw new Error('relay link not ready')
        }
        return { sources: [fresh], subtitles: response.subtitles }
      }}
      onCheckWaiting={async () =>
        (await client.getRelayPlayback({ target })).state ===
        RelayPlaybackState.STILL_PREPARING
      }
    />
  )
}
