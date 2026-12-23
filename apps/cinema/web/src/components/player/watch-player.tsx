import * as React from 'react'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError, createClient } from '@connectrpc/connect'
import {
  CinemaService,
  NoPlayableSourceErrorSchema,
  NoPlayableSourceReason,
  type GetPlaybackResponse,
  type PlayableRef,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { FullScreenSpinner } from '@lumavault/ui/components/ui/custom/page-states'
import { useMutation, useQuery, useTransport } from '@lumavault/ui/rpc'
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
  const [capabilities] = React.useState(detectPlaybackCapabilities)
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

  const { sources, audioTracks } = playback.data
  if (!sources[0]) {
    return <NoSourceMessage />
  }

  const nextEpisode = playback.data.nextEpisode

  const refreshPlayback = async (): Promise<RefreshedPlayback> => {
    const result = await playback.refetch()
    if (result.isError || !result.data) {
      throw result.error ?? new Error('no playback source')
    }
    return toRefreshedPlayback(result.data)
  }

  const checkFile = async () => {
    const client = createClient(CinemaService, transport)
    return (await client.getPlaybackFile({ target: { target } })).mediaFileId
  }

  return (
    <Player
      initialSources={toPlayerSources(playback.data)}
      initialSubtitles={playback.data.subtitles}
      initialAudioTracks={audioTracks}
      originalLanguage={playback.data.originalLanguage}
      titleKey={titleKeyOf(playback.data)}
      resumePositionMs={playback.data.resumePositionMs}
      onReportProgress={(report: ProgressReport) =>
        reportProgress({ target: { target }, ...report })
      }
      onRefreshPlayback={refreshPlayback}
      fileId={playback.data.mediaFileId}
      onCheckFile={checkFile}
      nowPlaying={nowPlayingOf(playback.data)}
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
