import {
  CinemaService,
  NoPlayableSourceReason,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { DOWNLOAD_PLAYLIST_TTL_SECONDS } from '#/auth/constants.js'
import { listAudioTracksByMediaFileId } from '#/data/cinema/audio/get-audio-tracks.js'
import { getOriginalMediaFileByTarget } from '#/data/cinema/media-file/get-media-file.js'
import { listObjectLayouts } from '#/data/cinema/object-layout/get-object-layout.js'
import type { ObjectLayout } from '#/data/cinema/object-layout/types.js'
import { getFirstVideoVariant } from '#/data/cinema/video-variant/get-video-variant.js'
import { log } from '#/lib/logger.js'
import type { ApiModule } from '#/server/modules.js'
import { getOriginalLanguage } from '#/services/cinema-library/index.js'

import {
  audioTrackToWire,
  createArtUrlSigner,
  hlsPlaybackSourceToWire,
  missingHlsReason,
  noPlayableSourceError,
  playableRefFromWire,
  requireCinemaAccess,
  supportsHlsContainer,
  supportsVideoCodec,
  targetNotFoundError,
} from './convert.js'
import {
  createGatewayRangeReader,
  createHlsUrlSigner,
  readObjectLayout,
} from './hls.js'
import { getPlayingInfo, logPlaybackEvent } from './play-details.js'

export const module: ApiModule = {
  name: 'cinema-download',
  rpc(router, ctx) {
    const signHlsMasterUrl = createHlsUrlSigner(ctx)
    const artUrl = createArtUrlSigner(ctx)
    const readRange = createGatewayRangeReader(ctx)

    // The sweep saves most layouts; one it has not reached yet is read from the Gateway, and
    // the master request saves it moments later. An unreadable one counts as an unknown codec.
    const loadLayout = async (
      objectId: string,
    ): Promise<ObjectLayout | null> => {
      const saved = (await listObjectLayouts(ctx.db, [objectId])).get(objectId)
      if (saved) {
        return saved
      }
      try {
        return await readObjectLayout(ctx, objectId, readRange)
      } catch (err) {
        log().error(
          { err, object_id: objectId },
          'failed to read an object layout',
        )
        return null
      }
    }

    router.rpc(CinemaService.method.startDownload, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const target = playableRefFromWire(req.target)

      const lookup = await getOriginalMediaFileByTarget(ctx.db, target)
      if (lookup.status === 'missing_target') {
        throw targetNotFoundError(target)
      }
      if (lookup.status === 'no_file') {
        throw noPlayableSourceError(target, NoPlayableSourceReason.NO_FILE)
      }
      const mediaFileId = lookup.source.file.id

      const [allAudioTracks, videoVariant] = await Promise.all([
        listAudioTracksByMediaFileId(ctx.db, mediaFileId),
        getFirstVideoVariant(ctx.db, mediaFileId),
      ])
      const missing = missingHlsReason(videoVariant !== null, allAudioTracks)
      if (videoVariant === null || missing !== null) {
        throw noPlayableSourceError(
          target,
          missing ?? NoPlayableSourceReason.NOT_CONVERTED,
          `${target.kind} has no HLS file`,
        )
      }
      // Only audio stored on its own reaches the download.
      const audioTracks = allAudioTracks.filter(
        (track) => track.objectId !== null,
      )
      if (!supportsHlsContainer(req.capabilities)) {
        throw noPlayableSourceError(
          target,
          NoPlayableSourceReason.UNSPECIFIED,
          'device does not play HLS',
        )
      }
      const layout = await loadLayout(videoVariant.objectId)
      if (!supportsVideoCodec(req.capabilities, layout?.codec)) {
        throw noPlayableSourceError(
          target,
          NoPlayableSourceReason.UNSPECIFIED,
          `${target.kind} has no video this device plays`,
        )
      }

      const [{ movie, series, episode }, originalLanguage] = await Promise.all([
        getPlayingInfo(ctx.db, target, viewer.userId, artUrl),
        getOriginalLanguage(ctx, target),
      ])
      await logPlaybackEvent(ctx.db, {
        userId: viewer.userId,
        target,
        mediaFileId,
        kind: 'offline_download',
      })

      return {
        master: hlsPlaybackSourceToWire(
          signHlsMasterUrl(mediaFileId, {
            ttlSeconds: DOWNLOAD_PLAYLIST_TTL_SECONDS,
          }),
        ),
        mediaFileId,
        movie,
        series,
        episode,
        audioTracks: audioTracks.map(audioTrackToWire),
        originalLanguage: originalLanguage ?? '',
      }
    })
  },
}
