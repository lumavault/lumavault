import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { listAudioTracksByMediaFileId } from '#/data/cinema/audio/get-audio-tracks.js'
import { getOriginalMediaFileByTarget } from '#/data/cinema/media-file/get-media-file.js'
import { listActiveSubtitleTracksByMediaFileId } from '#/data/cinema/subtitle/get-subtitle.js'
import { getFirstVideoVariant } from '#/data/cinema/video-variant/get-video-variant.js'
import { getWatchProgress } from '#/data/cinema/watch-progress/get-watch-progress.js'
import { log } from '#/lib/logger.js'
import { queueNextEpisodes } from '#/routers/cinema-sources/auto-queue.js'
import type { ApiModule } from '#/server/modules.js'
import { getOriginalLanguage } from '#/services/cinema-library/index.js'

import {
  audioTrackToWire,
  createArtUrlSigner,
  createMediaUrlSigner,
  hlsPlaybackSourceToWire,
  noPlayableSourceError,
  playableRefFromWire,
  playbackSourceToWire,
  requireCinemaAccess,
  resumePositionFromProgress,
  subtitleTrackToWire,
  supportsHlsContainer,
  targetNotFoundError,
} from './convert.js'
import { createHlsUrlSigner } from './hls.js'
import { getPlayingInfo, logPlaybackEvent } from './play-details.js'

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
        getOriginalLanguage(ctx.db, target),
      ])
      if (lookup.status === 'missing_target') {
        throw targetNotFoundError(target)
      }
      if (lookup.status === 'no_file') {
        throw noPlayableSourceError(target)
      }

      const { file } = lookup.source
      const [audioTracks, videoVariant] = await Promise.all([
        listAudioTracksByMediaFileId(ctx.db, file.id),
        getFirstVideoVariant(ctx.db, file.id),
      ])

      // A variant holds video only, so HLS also needs an audio track stored on its own.
      const hasHls =
        videoVariant !== null &&
        audioTracks.some((track) => track.objectId !== null)
      const playsHls = hasHls && supportsHlsContainer(req.capabilities)
      const sources = [
        ...(playsHls
          ? [hlsPlaybackSourceToWire(signHlsMasterUrl(file.id))]
          : []),
        ...(lookup.source.hasMp4 && file.objectId !== null
          ? [playbackSourceToWire(file, signMediaUrl(file.objectId))]
          : []),
      ]
      if (sources.length === 0) {
        throw noPlayableSourceError(
          target,
          hasHls
            ? 'device does not play HLS'
            : `${target.kind} has no HLS file`,
        )
      }

      const subtitles = await listActiveSubtitleTracksByMediaFileId(
        ctx.db,
        file.id,
      )
      await logPlaybackEvent(ctx.db, {
        userId: viewer.userId,
        target,
        mediaFileId: file.id,
        kind: 'playback',
      })
      // Queueing the next episodes waits on the catalog, so it runs after the reply and a
      // failure never costs the viewer their playback.
      if (target.kind === 'episode') {
        void queueNextEpisodes(ctx, viewer.userId, target.id).catch(
          (err: unknown) =>
            log().error(
              { err, episode_id: target.id },
              'failed to queue the next episodes',
            ),
        )
      }

      return {
        sources,
        subtitles: subtitles.map((track) =>
          subtitleTrackToWire(track, signMediaUrl(track.objectId)),
        ),
        resumePositionMs: resumePositionFromProgress(progress),
        durationMs: progress?.durationMs ?? 0n,
        audioTracks: audioTracks.map(audioTrackToWire),
        originalLanguage: originalLanguage ?? '',
        mediaFileId: file.id,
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
  },
}
