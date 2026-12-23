import * as React from 'react'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError, createClient } from '@connectrpc/connect'
import { createQueryOptions } from '@connectrpc/connect-query'
import {
  CinemaService,
  NoPlayableSourceErrorSchema,
  NoPlayableSourceReason,
  type GetPlaybackResponse,
  type PlayableRef,
  type QualityTier,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { FullScreenSpinner } from '@lumavault/ui/components/ui/custom/page-states'
import {
  useMutation,
  useQuery,
  useQueryClient,
  useTransport,
} from '@lumavault/ui/rpc'
import { useNavigate } from '@tanstack/react-router'
import { episodeCode } from '#/lib/format'

import { detectPlaybackCapabilities } from './capabilities'
import { HLS_MIME_TYPE, NO_PLAYABLE_SOURCE_MESSAGES } from './constants'
import {
  Player,
  type PlayerSource,
  type ProgressReport,
  type RefreshedPlayback,
} from './player'
import type { NowPlaying } from './player-controls'
import { PlayerMessage } from './player-message'
import { loadQualityCap } from './quality-prefs'

export type WatchTarget = Exclude<PlayableRef['target'], { case: undefined }>

// Why the server has nothing to play, or undefined when the error is something else.
function noPlayableSourceReason(
  error: unknown,
): NoPlayableSourceReason | undefined {
  if (
    !(error instanceof ConnectError) ||
    error.code !== Code.FailedPrecondition
  ) {
    return undefined
  }
  return error.findDetails(NoPlayableSourceErrorSchema)[0]?.reason
}

// Movie title, or series title with the episode code and name.
function nowPlayingOf(playback: GetPlaybackResponse): NowPlaying | undefined {
  if (playback.movie) {
    return { title: playback.movie.title }
  }
  const { series, episode } = playback
  if (!series || !episode) {
    return undefined
  }
  return {
    title: series.title,
    detail: `${episodeCode(episode.seasonNumber, episode.episodeNumber)} ${episode.title}`,
  }
}

// Library sources are HLS playlists or files played with byte ranges, told apart by MIME type.
function toPlayerSources(playback: GetPlaybackResponse): PlayerSource[] {
  return playback.sources.map((source) => ({
    url: source.url,
    expiresAt: source.expiresAt ? timestampDate(source.expiresAt) : undefined,
    format: source.mimeType === HLS_MIME_TYPE ? 'hls' : 'file',
    airplayUrl: playback.airplaySource?.url,
  }))
}

// Fresh links from a GetPlayback reply, rejecting when it has nothing to play.
export function toRefreshedPlayback(
  playback: GetPlaybackResponse,
): RefreshedPlayback {
  if (!playback.sources[0]) {
    throw new Error('no playback source')
  }
  return {
    sources: toPlayerSources(playback),
    subtitles: playback.subtitles,
    audioTracks: playback.audioTracks,
    qualityTiers: playback.qualityTiers,
    fileId: playback.mediaFileId,
  }
}

// Key an audio switch is remembered under: the movie, or the whole series for episodes.
function titleKeyOf(playback: GetPlaybackResponse): string {
  if (playback.movie) {
    return `movie:${playback.movie.id}`
  }
  return playback.series ? `series:${playback.series.id}` : ''
}

function NoSourceMessage({
  reason = NoPlayableSourceReason.UNSPECIFIED,
}: {
  reason?: NoPlayableSourceReason
}) {
  return <PlayerMessage title={NO_PLAYABLE_SOURCE_MESSAGES[reason]} />
}

// Loads stream links for a movie or episode and plays them, saving progress as it goes.
export function WatchPlayer({ target }: { target: WatchTarget }) {
  const transport = useTransport()
  const queryClient = useQueryClient()
  const [capabilities] = React.useState(() => ({
    ...detectPlaybackCapabilities(),
    maxQuality: loadQualityCap(),
  }))
  // The latest reply the player asked for itself, such as for another quality.
  const [refreshed, setRefreshed] = React.useState<GetPlaybackResponse>()
  const playback = useQuery(
    CinemaService.method.getPlayback,
    { target: { target }, capabilities },
    {
      // Links and the resume position must be fresh on every visit and change only on request.
      staleTime: Infinity,
      gcTime: 0,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
  )
  const { mutate: reportProgress } = useMutation(
    CinemaService.method.reportProgress,
  )
  const navigate = useNavigate()

  if (playback.isPending) {
    return <FullScreenSpinner className="bg-black" />
  }
  if (!playback.data) {
    const reason = noPlayableSourceReason(playback.error)
    if (reason !== undefined) {
      return <NoSourceMessage reason={reason} />
    }
    return (
      <PlayerMessage
        title="Something went wrong playing this title."
        onRetry={() => void playback.refetch()}
      />
    )
  }

  const latest = refreshed ?? playback.data
  const { sources, audioTracks } = latest
  if (!sources[0]) {
    return <NoSourceMessage />
  }

  const nextEpisode = latest.nextEpisode

  const refreshPlayback = async (
    maxQuality: QualityTier,
  ): Promise<RefreshedPlayback> => {
    // Never kept, so the next visit asks for a fresh resume position.
    const response = await queryClient.fetchQuery({
      ...createQueryOptions(
        CinemaService.method.getPlayback,
        {
          target: { target },
          capabilities: { ...detectPlaybackCapabilities(), maxQuality },
        },
        { transport },
      ),
      staleTime: 0,
      gcTime: 0,
    })
    const fresh = toRefreshedPlayback(response)
    setRefreshed(response)
    return fresh
  }

  const checkFile = async () => {
    const client = createClient(CinemaService, transport)
    return (await client.getPlaybackFile({ target: { target } })).mediaFileId
  }

  return (
    <Player
      initialSources={toPlayerSources(latest)}
      initialSubtitles={latest.subtitles}
      initialAudioTracks={audioTracks}
      initialQualityTiers={latest.qualityTiers}
      originalLanguage={latest.originalLanguage}
      titleKey={titleKeyOf(latest)}
      resumePositionMs={latest.resumePositionMs}
      onReportProgress={(report: ProgressReport) =>
        reportProgress({ target: { target }, ...report })
      }
      onRefreshPlayback={refreshPlayback}
      fileId={latest.mediaFileId}
      onCheckFile={checkFile}
      nowPlaying={nowPlayingOf(latest)}
      nextEpisode={nextEpisode}
      onPlayNext={
        nextEpisode
          ? () =>
              // Replaces the entry so Back leaves the player instead of returning to the last episode.
              void navigate({
                to: '/watch/episode/$episodeId',
                params: { episodeId: nextEpisode.id },
                replace: true,
              })
          : undefined
      }
    />
  )
}
