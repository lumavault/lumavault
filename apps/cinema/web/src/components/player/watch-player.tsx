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

import {
  detectPlaybackCapabilities,
  type PlaybackCapabilitiesInit,
} from './capabilities'
import type { CastTitle } from './cast-media'
import { NO_PLAYABLE_SOURCE_MESSAGES } from './constants'
import {
  Player,
  type PlayerSource,
  type ProgressReport,
  type RefreshedPlayback,
} from './player'
import type { NowPlaying } from './player-controls'
import { PlayerMessage } from './player-message'
import { loadQualityCap } from './quality-prefs'
import { useCastProgressLink } from './use-cast'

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

function toPlayerSources(playback: GetPlaybackResponse): PlayerSource[] {
  return playback.sources.map((source) => ({
    url: source.url,
    expiresAt: source.expiresAt ? timestampDate(source.expiresAt) : undefined,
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
    audioTracks: playback.audioTracks,
    qualityTiers: playback.qualityTiers,
    fileId: playback.mediaFileId,
  }
}

// What a TV shows while it loads and when paused. A reply with no link has nothing to show.
function toCastTitle(playback: GetPlaybackResponse): CastTitle | null {
  const source = playback.sources[0]
  if (!source) {
    return null
  }
  const playing = nowPlayingOf(playback)
  return {
    url: source.url,
    title: playing?.title ?? '',
    subtitle: playing?.detail,
    imageUrl:
      playback.movie?.posterUrl ||
      playback.series?.posterUrl ||
      playback.episode?.stillUrl ||
      undefined,
    progressUrl: playback.progressUrl,
  }
}

// Key an audio switch is remembered under: the movie, or the whole series for episodes.
export function titleKeyOf(playback: GetPlaybackResponse): string {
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
  const castKey = `${target.case}:${target.value}`
  // The progress link expires with the sources it came beside.
  const own = refreshed ?? playback.data
  const ownExpiry = own?.sources[0]?.expiresAt
  useCastProgressLink(
    castKey,
    own?.progressUrl ?? '',
    ownExpiry ? timestampDate(ownExpiry) : undefined,
  )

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

  // Asks again with what the TV plays. The reply is not kept, so the browser's own links stay.
  const castPlayback = async (
    capabilities: PlaybackCapabilitiesInit,
  ): Promise<CastTitle | null> => {
    const client = createClient(CinemaService, transport)
    try {
      return toCastTitle(
        await client.getPlayback({ target: { target }, capabilities }),
      )
    } catch (error) {
      // The server has no version of the title this TV plays.
      if (noPlayableSourceReason(error) !== undefined) {
        return null
      }
      throw error
    }
  }

  const checkFile = async () => {
    const client = createClient(CinemaService, transport)
    return (await client.getPlaybackFile({ target: { target } })).mediaFileId
  }

  return (
    <Player
      initialSources={toPlayerSources(latest)}
      initialAudioTracks={audioTracks}
      initialQualityTiers={latest.qualityTiers}
      mainAudioLanguage={latest.mainAudioLanguage}
      originalLanguage={latest.originalLanguage}
      titleKey={titleKeyOf(latest)}
      resumePositionMs={latest.resumePositionMs}
      onReportProgress={(report: ProgressReport) =>
        reportProgress({ target: { target }, ...report })
      }
      onRefreshPlayback={refreshPlayback}
      fileId={latest.mediaFileId}
      onCheckFile={checkFile}
      castKey={castKey}
      onCastPlayback={castPlayback}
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
