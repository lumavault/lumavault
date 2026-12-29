import * as React from 'react'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError, createClient } from '@connectrpc/connect'
import {
  CatalogKind,
  CinemaService,
  type GetPlaybackResponse,
  type PlayableRef,
  type QualityTier,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  RelayPlaybackState,
  ViewerStep,
  type GetRelayPlaybackResponse,
  type SourceTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useMutation, useQuery, useTransport } from '@lumavault/ui/rpc'
import { detectPlaybackCapabilities } from '#/components/player/capabilities'
import { usePlayNowReport } from '#/components/player/play-now-report'
import {
  Player,
  type PlayerSource,
  type RefreshedPlayback,
} from '#/components/player/player'
import type { NowPlaying } from '#/components/player/player-controls'
import { PlayerMessage } from '#/components/player/player-message'
import { CastAllowedContext } from '#/components/player/use-cast'
import {
  titleKeyOf,
  toRefreshedPlayback,
} from '#/components/player/watch-player'
import { RELAY_PLAYBACK_REFRESH_MS } from '#/components/sources/constants'
import {
  PreparingScreen,
  useMyActiveRequestId,
} from '#/components/sources/relay-preparing'
import { useRequestStats } from '#/components/sources/use-request-stats'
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
  }
}

// The title's name from the title call, shared with the title page the viewer came from.
function useNowPlaying(target: SourceTarget): NowPlaying | undefined {
  const { case: kind, value } = target.target
  const title = useQuery(
    CinemaService.method.getTitle,
    {
      title: {
        case: 'tmdb',
        value:
          kind === 'episode'
            ? { kind: CatalogKind.SERIES, tmdbId: value.tmdbSeriesId }
            : { kind: CatalogKind.MOVIE, tmdbId: value },
      },
    },
    { enabled: kind !== undefined, staleTime: Infinity },
  )
  const name = title.data?.title.value?.title
  if (!name) {
    return undefined
  }
  return kind === 'episode'
    ? {
        title: name,
        detail: episodeCode(value.seasonNumber, value.episodeNumber),
      }
    : { title: name }
}

// Waits until a Play now title can be watched, then plays it, saving progress to its library
// title. Once the download is stored, it moves to the library copy at the same position.
export function RelayWatch({ target }: { target: SourceTarget }) {
  const transport = useTransport()
  const client = createClient(CinemaSourcesService, transport)
  const cinema = createClient(CinemaService, transport)
  // The relay stops answering once the job is stored, so the library title is kept from its replies.
  const libraryTargetRef = React.useRef<PlayableRef | undefined>(undefined)
  const storedRef = React.useRef(false)
  const [library, setLibrary] = React.useState<GetPlaybackResponse | null>(null)
  const nowPlaying = useNowPlaying(target)
  const timings = usePlayNowReport(target)
  const requestId = useMyActiveRequestId(target)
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
  // The relay poll above says when the link is ready; the stream adds live stats meanwhile.
  const preparing =
    playback.data !== undefined && !toPlayerSource(playback.data)
  const stats = useRequestStats([target], preparing).statsOf(target)

  if (playback.isPending) {
    return (
      <PreparingScreen step={ViewerStep.UNSPECIFIED} requestId={requestId} />
    )
  }
  if (!playback.data) {
    if (ConnectError.from(playback.error).code === Code.NotFound) {
      return (
        <PlayerMessage
          title="This title isn't ready to play."
          description="Request it again from its title page to watch it."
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
        step={playback.data.step}
        percent={playback.data.percent}
        mode={playback.data.mode}
        requestId={requestId}
        placeInLine={stats?.placeInLine}
        live={stats?.live}
      />
    )
  }

  libraryTargetRef.current ??= playback.data.libraryTarget

  const refreshPlayback = async (
    maxQuality: QualityTier,
  ): Promise<RefreshedPlayback> => {
    if (!storedRef.current) {
      try {
        const response = await client.getRelayPlayback({ target })
        libraryTargetRef.current ??= response.libraryTarget
        const fresh = toPlayerSource(response)
        if (!fresh) {
          throw new Error('relay link not ready')
        }
        return { sources: [fresh] }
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
      capabilities: { ...detectPlaybackCapabilities(), maxQuality },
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
    <CastAllowedContext value={false}>
      <Player
        relay={!library}
        initialSources={[source]}
        titleKey={library ? titleKeyOf(library) : undefined}
        mainAudioLanguage={library?.mainAudioLanguage}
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
    </CastAllowedContext>
  )
}
