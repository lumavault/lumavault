import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  CinemaService,
  type GetPlaybackResponseSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { listAudioTracksByMediaFileId } from '#/data/cinema/audio/get-audio-tracks.js'
import {
  getEpisodeSeriesId,
  getPlayableEpisodesBySeriesId,
} from '#/data/cinema/episode/get-episode.js'
import { getOriginalMediaFileByTarget } from '#/data/cinema/media-file/get-media-file.js'
import { getPlayableMovieById } from '#/data/cinema/movie/get-movie.js'
import { createPlaybackEvent } from '#/data/cinema/playback-event/create-playback-event.js'
import type { CreatePlaybackEventInput } from '#/data/cinema/playback-event/types.js'
import { getPlayableSeriesById } from '#/data/cinema/series/get-series.js'
import { listActiveSubtitleTracksByMediaFileId } from '#/data/cinema/subtitle/get-subtitle.js'
import { getWatchProgress } from '#/data/cinema/watch-progress/get-watch-progress.js'
import type { WatchProgressTarget } from '#/data/cinema/watch-progress/types.js'
import type { DbOrTx } from '#/db/index.js'
import { log } from '#/lib/logger.js'
import { queueNextEpisode } from '#/routers/cinema-sources/auto-queue.js'
import type { ApiModule } from '#/server/modules.js'
import { getOriginalLanguage } from '#/services/cinema-library/index.js'

import { HLS_MIN_RENDITION_TRACKS } from './constants.js'
import {
  audioTrackToWire,
  createArtUrlSigner,
  createMediaUrlSigner,
  downloadToWire,
  episodeToWire,
  hlsPlaybackSourceToWire,
  movieToWire,
  noDownloadableFileError,
  noPlayableSourceError,
  playableRefFromWire,
  playbackSourceToWire,
  requireCinemaAccess,
  resumePositionFromProgress,
  seriesSummaryToWire,
  subtitleTrackToWire,
  supportsHlsContainer,
  targetNotFoundError,
  type ArtUrlSigner,
} from './convert.js'
import { createHlsUrlSigner } from './hls.js'

type PlayingInfo = Pick<
  MessageInitShape<typeof GetPlaybackResponseSchema>,
  'movie' | 'series' | 'episode' | 'nextEpisode'
>

// Describes what is playing for the player's title, and which episode comes next.
async function getPlayingInfo(
  db: DbOrTx,
  target: WatchProgressTarget,
  userId: string,
  artUrl: ArtUrlSigner,
): Promise<PlayingInfo> {
  if (target.kind === 'movie') {
    const movie = await getPlayableMovieById(db, target.id, userId)
    return { movie: movie ? movieToWire(movie, artUrl) : undefined }
  }
  const seriesId = await getEpisodeSeriesId(db, target.id)
  if (!seriesId) {
    return {}
  }
  const [series, episodes] = await Promise.all([
    getPlayableSeriesById(db, seriesId, userId),
    getPlayableEpisodesBySeriesId(db, seriesId, userId),
  ])
  const index = episodes.findIndex((episode) => episode.id === target.id)
  const episode = episodes[index]
  const next = index >= 0 ? episodes[index + 1] : undefined
  return {
    series: series ? seriesSummaryToWire(series, artUrl) : undefined,
    episode: episode ? episodeToWire(episode, artUrl) : undefined,
    nextEpisode: next ? episodeToWire(next, artUrl) : undefined,
  }
}

// Eviction reads these events to protect recently linked files, but a failed write must
// never cost the viewer their playback, so it is logged and swallowed.
async function logPlaybackEvent(
  db: DbOrTx,
  input: CreatePlaybackEventInput,
): Promise<void> {
  try {
    await createPlaybackEvent(db, input)
  } catch (err) {
    log().error(
      { err, kind: input.kind, media_file_id: input.mediaFileId },
      'failed to log cinema playback event',
    )
  }
}

export const module: ApiModule = {
  name: 'cinema-playback',
  rpc(router, ctx) {
    const signMediaUrl = createMediaUrlSigner(ctx)
    const signHlsMasterUrl = createHlsUrlSigner(ctx)
    const artUrl = createArtUrlSigner(ctx)

    router.rpc(CinemaService.method.getPlayback, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const target = playableRefFromWire(req.target)

      const [lookup, progress, playing, originalLanguage] = await Promise.all([
        getOriginalMediaFileByTarget(ctx.db, target),
        getWatchProgress(ctx.db, viewer.userId, target),
        getPlayingInfo(ctx.db, target, viewer.userId, artUrl),
        getOriginalLanguage(ctx, target),
      ])
      if (lookup.status === 'missing_target') {
        throw targetNotFoundError(target)
      }
      if (lookup.status === 'no_file') {
        throw noPlayableSourceError(target)
      }

      const audioTracks = await listAudioTracksByMediaFileId(
        ctx.db,
        lookup.source.file.id,
      )

      const subtitles = await listActiveSubtitleTracksByMediaFileId(
        ctx.db,
        lookup.source.file.id,
      )
      await logPlaybackEvent(ctx.db, {
        userId: viewer.userId,
        target,
        mediaFileId: lookup.source.file.id,
        kind: 'playback',
      })
      // Queueing the next episode waits on the catalog, so it runs after the reply and a
      // failure never costs the viewer their playback.
      if (target.kind === 'episode') {
        void queueNextEpisode(ctx, viewer.userId, target.id).catch(
          (err: unknown) =>
            log().error(
              { err, episode_id: target.id },
              'failed to queue the next episode',
            ),
        )
      }
      const signed = signMediaUrl(lookup.source.file.objectId)
      const mp4Source = playbackSourceToWire(lookup.source.file, signed)
      const renditionCount = audioTracks.filter(
        (track) => track.objectId !== null,
      ).length
      const sources =
        lookup.source.file.hlsVideoObjectId !== null &&
        renditionCount >= HLS_MIN_RENDITION_TRACKS &&
        supportsHlsContainer(req.capabilities)
          ? [
              hlsPlaybackSourceToWire(signHlsMasterUrl(lookup.source.file.id)),
              mp4Source,
            ]
          : [mp4Source]

      return {
        sources,
        subtitles: subtitles.map((track) =>
          subtitleTrackToWire(track, signMediaUrl(track.objectId)),
        ),
        resumePositionMs: resumePositionFromProgress(progress),
        durationMs: progress?.durationMs ?? 0n,
        audioTracks: audioTracks.map(audioTrackToWire),
        originalLanguage: originalLanguage ?? '',
        mediaFileId: lookup.source.file.id,
        ...playing,
      }
    })

    // Polled by playing web players, so it neither signs links nor logs a playback event.
    router.rpc(CinemaService.method.getPlaybackFile, async (req, call) => {
      await requireCinemaAccess(call, ctx)
      const target = playableRefFromWire(req.target)
      const lookup = await getOriginalMediaFileByTarget(ctx.db, target)
      if (lookup.status === 'missing_target') {
        throw targetNotFoundError(target)
      }
      return {
        mediaFileId: lookup.status === 'ok' ? lookup.source.file.id : '',
      }
    })

    router.rpc(CinemaService.method.getDownload, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const target = playableRefFromWire(req.target)

      const lookup = await getOriginalMediaFileByTarget(ctx.db, target)
      if (lookup.status === 'missing_target') {
        throw targetNotFoundError(target)
      }
      if (lookup.status === 'no_file') {
        throw noDownloadableFileError(target)
      }

      await logPlaybackEvent(ctx.db, {
        userId: viewer.userId,
        target,
        mediaFileId: lookup.source.file.id,
        kind: 'offline_download',
      })

      const signed = signMediaUrl(lookup.source.file.objectId, {
        download: true,
      })
      return downloadToWire(lookup.source, signed)
    })
  },
}
