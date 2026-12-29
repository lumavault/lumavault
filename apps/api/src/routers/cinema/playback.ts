import {
  CinemaService,
  NoPlayableSourceReason,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { listAudioTracksByMediaFileId } from '#/data/cinema/audio/get-audio-tracks.js'
import { getOriginalMediaFileByTarget } from '#/data/cinema/media-file/get-media-file.js'
import { listActiveSubtitleTracksByMediaFileId } from '#/data/cinema/subtitle/get-subtitle.js'
import { getMainAudioLanguage } from '#/data/cinema/title-audio/get-title-audio.js'
import { listVideoVariantsByMediaFileId } from '#/data/cinema/video-variant/get-video-variant.js'
import { getWatchProgress } from '#/data/cinema/watch-progress/get-watch-progress.js'
import { log } from '#/lib/logger.js'
import { queueNextEpisodes } from '#/routers/cinema-sources/auto-queue.js'
import type { ApiModule } from '#/server/modules.js'
import { getOriginalLanguage } from '#/services/cinema-library/index.js'

import { AIRPLAY_PLAYER } from './constants.js'
import {
  audioTrackToWire,
  createArtUrlSigner,
  createMediaUrlSigner,
  hlsPlaybackSourceToWire,
  missingHlsReason,
  noPlayableSourceError,
  playableRefFromWire,
  playerProfileFromWire,
  qualityCapFromWire,
  qualityTierToWire,
  requireCinemaAccess,
  resumePositionFromProgress,
  subtitleTrackToWire,
  targetNotFoundError,
} from './convert.js'
import { planLadder } from './hls-ladder.js'
import {
  createGatewayRangeReader,
  createHlsUrlSigner,
  createLayoutLoader,
  loadLadderVideos,
} from './hls.js'
import { getPlayingInfo, logPlaybackEvent } from './play-details.js'
import { createProgressUrlSigner } from './progress-link.js'

export const module: ApiModule = {
  name: 'cinema-playback',
  rpc(router, ctx) {
    const signMediaUrl = createMediaUrlSigner(ctx)
    const signHlsMasterUrl = createHlsUrlSigner(ctx)
    const signProgressUrl = createProgressUrlSigner(ctx)
    const artUrl = createArtUrlSigner(ctx)
    const loadLayouts = createLayoutLoader(ctx, createGatewayRangeReader(ctx))

    router.rpc(CinemaService.method.getPlayback, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const target = playableRefFromWire(req.target)

      const [lookup, progress, playing, originalLanguage, mainAudioLanguage] =
        await Promise.all([
          getOriginalMediaFileByTarget(ctx.db, target),
          getWatchProgress(ctx.db, viewer.userId, target),
          getPlayingInfo(ctx.db, target, viewer.userId, artUrl),
          getOriginalLanguage(ctx.db, target),
          getMainAudioLanguage(ctx.db, target),
        ])
      if (lookup.status === 'missing_target') {
        throw targetNotFoundError(target)
      }
      if (lookup.status === 'no_file') {
        throw noPlayableSourceError(target, NoPlayableSourceReason.NO_FILE)
      }

      const { file } = lookup.source
      const [audioTracks, videoVariants] = await Promise.all([
        listAudioTracksByMediaFileId(ctx.db, file.id),
        listVideoVariantsByMediaFileId(ctx.db, file.id),
      ])
      const missing = missingHlsReason(videoVariants.length > 0, audioTracks)
      if (missing !== null) {
        throw noPlayableSourceError(
          target,
          missing,
          `${target.kind} has no HLS file`,
        )
      }

      // The rest of the capabilities choose qualities. The containers do not matter, since HLS is
      // all there is.
      const player = req.capabilities && {
        profile: playerProfileFromWire(req.capabilities),
        cap: qualityCapFromWire(req.capabilities.maxQuality),
      }
      const ladder =
        player &&
        planLadder(
          await loadLadderVideos(
            ctx.db,
            loadLayouts,
            videoVariants.map((variant) => variant.objectId),
          ),
          player.profile,
          player.cap,
        )
      if (ladder?.appleDevicesOnly) {
        throw noPlayableSourceError(
          target,
          NoPlayableSourceReason.APPLE_DEVICES_ONLY,
          `${target.kind} plays only on Apple devices`,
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

      const source = signHlsMasterUrl(file.id, {
        // Without capabilities there is no ladder to pick, so the original plays.
        player: player ?? { videoObjectId: videoVariants[0]!.objectId },
      })
      return {
        sources: [hlsPlaybackSourceToWire(source)],
        subtitles: subtitles.map((track) =>
          subtitleTrackToWire(track, signMediaUrl(track.objectId)),
        ),
        resumePositionMs: resumePositionFromProgress(progress),
        durationMs: progress?.durationMs ?? 0n,
        audioTracks: audioTracks.map(audioTrackToWire),
        originalLanguage: originalLanguage ?? '',
        mainAudioLanguage: mainAudioLanguage ?? '',
        mediaFileId: file.id,
        qualityTiers: ladder?.tiers.map(qualityTierToWire) ?? [],
        airplaySource:
          player &&
          hlsPlaybackSourceToWire(
            signHlsMasterUrl(file.id, {
              player: { profile: AIRPLAY_PLAYER, cap: player.cap },
            }),
          ),
        progressUrl: signProgressUrl(viewer.userId, target, source.expiresAt),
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
