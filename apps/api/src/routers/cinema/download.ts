import { Code, ConnectError } from '@connectrpc/connect'
import {
  CinemaService,
  NoPlayableSourceReason,
  type PlaybackCapabilities,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { DOWNLOAD_PLAYLIST_TTL_SECONDS } from '#/auth/constants.js'
import { listAudioTracksByMediaFileId } from '#/data/cinema/audio/get-audio-tracks.js'
import { listStoredMediaFileObjects } from '#/data/cinema/media-file/get-media-file-objects.js'
import { getOriginalMediaFileByTarget } from '#/data/cinema/media-file/get-media-file.js'
import { getMainAudioLanguage } from '#/data/cinema/title-audio/get-title-audio.js'
import { listVideoVariantsByMediaFileId } from '#/data/cinema/video-variant/get-video-variant.js'
import type { WatchProgressTarget } from '#/data/cinema/watch-progress/types.js'
import type { ApiModule } from '#/server/modules.js'
import {
  getOriginalLanguage,
  TIERS,
  type QualityTier,
} from '#/services/cinema-library/index.js'

import {
  audioTrackToWire,
  createArtUrlSigner,
  hlsPlaybackSourceToWire,
  missingHlsReason,
  noPlayableSourceError,
  playableRefFromWire,
  playerProfileFromWire,
  qualityCapFromWire,
  qualityTierToWire,
  requireCinemaAccess,
  supportsHlsContainer,
  supportsVideoCodec,
  targetNotFoundError,
} from './convert.js'
import {
  isStandardRange,
  playsVideo,
  videoTier,
  type LadderVideo,
} from './hls-ladder.js'
import {
  createGatewayRangeReader,
  createHlsUrlSigner,
  createLayoutLoader,
  loadLadderVideos,
} from './hls.js'
import { getPlayingInfo, logPlaybackEvent } from './play-details.js'

/** One quality a title downloads in, and the one file it takes. */
interface DownloadChoice {
  tier: QualityTier
  objectId: string
  sizeBytes: number
  hdr: boolean
}

/**
 * The file each quality takes from a title's videos, highest quality first. The smaller file
 * wins, except that at 1080p and 720p a device that shows HDR takes the smallest HDR file when
 * there is one. With nothing the device surely plays, it takes what it decodes: it converts an
 * HDR video for a standard-range screen itself.
 */
function downloadChoices(
  videos: readonly LadderVideo[],
  capabilities: PlaybackCapabilities,
): DownloadChoice[] {
  const player = playerProfileFromWire(capabilities)
  const playable = videos.filter(({ layout }) => playsVideo(player, layout))
  const usable =
    playable.length > 0
      ? playable
      : videos.filter(({ layout }) =>
          supportsVideoCodec(capabilities, layout?.codec),
        )
  const candidates = usable.flatMap(({ objectId, layout }) =>
    layout
      ? [
          {
            // Every readable video has a size, so one without counts as the lowest quality.
            tier: videoTier(layout) ?? '480p',
            objectId,
            sizeBytes: layout.sizeBytes,
            hdr: !isStandardRange(layout),
          },
        ]
      : [],
  )
  return TIERS.flatMap((tier) => {
    const files = candidates
      .filter((file) => file.tier === tier)
      .sort((a, b) => a.sizeBytes - b.sizeBytes)
    const hdrFile =
      player.hdr && (tier === '1080p' || tier === '720p')
        ? files.find((file) => file.hdr)
        : undefined
    const chosen = hdrFile ?? files[0]
    return chosen ? [chosen] : []
  })
}

export const module: ApiModule = {
  name: 'cinema-download',
  rpc(router, ctx) {
    const signHlsMasterUrl = createHlsUrlSigner(ctx)
    const artUrl = createArtUrlSigner(ctx)
    const loadLayouts = createLayoutLoader(ctx, createGatewayRangeReader(ctx))

    // What the device can download of a title. Both calls use it, so a listed size is always
    // the size of the file StartDownload hands out.
    const findDownload = async (
      target: WatchProgressTarget,
      capabilities: PlaybackCapabilities | undefined,
    ) => {
      const lookup = await getOriginalMediaFileByTarget(ctx.db, target)
      if (lookup.status === 'missing_target') {
        throw targetNotFoundError(target)
      }
      if (lookup.status === 'no_file') {
        throw noPlayableSourceError(target, NoPlayableSourceReason.NO_FILE)
      }
      const mediaFileId = lookup.source.file.id

      const [allAudioTracks, videoVariants] = await Promise.all([
        listAudioTracksByMediaFileId(ctx.db, mediaFileId),
        listVideoVariantsByMediaFileId(ctx.db, mediaFileId),
      ])
      const missing = missingHlsReason(allAudioTracks)
      if (missing !== null) {
        throw noPlayableSourceError(
          target,
          missing,
          `${target.kind} has no HLS file`,
        )
      }
      // Only audio stored on its own reaches the download.
      const audioTracks = allAudioTracks.filter(
        (track) => track.objectId !== null,
      )
      if (!capabilities || !supportsHlsContainer(capabilities)) {
        throw noPlayableSourceError(
          target,
          NoPlayableSourceReason.UNSPECIFIED,
          'device does not play HLS',
        )
      }
      const videos = await loadLadderVideos(
        ctx.db,
        loadLayouts,
        videoVariants.map((variant) => variant.objectId),
      )
      const choices = downloadChoices(videos, capabilities)
      if (choices.length === 0) {
        throw noPlayableSourceError(
          target,
          NoPlayableSourceReason.UNSPECIFIED,
          `${target.kind} has no video this device plays`,
        )
      }
      return { mediaFileId, audioTracks, choices }
    }

    router.rpc(CinemaService.method.getDownloadOptions, async (req, call) => {
      await requireCinemaAccess(call, ctx)
      const target = playableRefFromWire(req.target)
      const { mediaFileId, choices } = await findDownload(
        target,
        req.capabilities,
      )
      // The app takes every audio track as stored and every subtitle, never a fallback.
      const objects = await listStoredMediaFileObjects(ctx.db, mediaFileId)
      const sharedBytes = objects
        .filter(
          ({ audio, isAacFallback, isStereoFallback, subtitle }) =>
            (audio && !isAacFallback && !isStereoFallback) || subtitle,
        )
        .reduce((sum, { sizeBytes }) => sum + (sizeBytes ?? 0n), 0n)
      return {
        options: choices.map(({ tier, sizeBytes, hdr }) => ({
          quality: qualityTierToWire(tier),
          sizeBytes: BigInt(sizeBytes) + sharedBytes,
          hdr,
        })),
      }
    })

    router.rpc(CinemaService.method.startDownload, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const target = playableRefFromWire(req.target)
      const cap = req.capabilities
        ? qualityCapFromWire(req.capabilities.maxQuality)
        : null
      if (cap === null) {
        throw new ConnectError('max_quality is required', Code.InvalidArgument)
      }
      const { mediaFileId, audioTracks, choices } = await findDownload(
        target,
        req.capabilities,
      )
      const { objectId: videoObjectId } =
        choices.find(({ tier }) => TIERS.indexOf(tier) >= TIERS.indexOf(cap)) ??
        choices.at(-1)!

      const [{ movie, series, episode }, originalLanguage, mainAudioLanguage] =
        await Promise.all([
          getPlayingInfo(ctx.db, target, viewer.userId, artUrl),
          getOriginalLanguage(ctx.db, target),
          getMainAudioLanguage(ctx.db, target),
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
            player: { videoObjectId },
            ttlSeconds: DOWNLOAD_PLAYLIST_TTL_SECONDS,
          }),
        ),
        mediaFileId,
        movie,
        series,
        episode,
        audioTracks: audioTracks.map(audioTrackToWire),
        originalLanguage: originalLanguage ?? '',
        mainAudioLanguage: mainAudioLanguage ?? '',
      }
    })
  },
}
