import { Code, ConnectError } from '@connectrpc/connect'
import {
  CinemaService,
  type AudioTrackInput,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { createAudioTracks } from '#/data/cinema/audio/create-audio-tracks.js'
import { getAudioTrackByObjectId } from '#/data/cinema/audio/get-audio-tracks.js'
import type { NewAudioTrack } from '#/data/cinema/audio/types.js'
import { createMediaFile } from '#/data/cinema/media-file/create-media-file.js'
import {
  getMediaFileById,
  getMediaFileByObjectId,
  getMediaFilePage,
} from '#/data/cinema/media-file/get-media-file.js'
import type { MediaContainerValue } from '#/data/cinema/media-file/types.js'
import { getSubtitleTrackByObjectId } from '#/data/cinema/subtitle/get-subtitle.js'
import { createVideoVariant } from '#/data/cinema/video-variant/create-video-variant.js'
import { getVideoVariantByObjectId } from '#/data/cinema/video-variant/get-video-variant.js'
import { getActiveObjectClaim } from '#/data/iam/object-claim/get-object-claim.js'
import { getUploadReservation } from '#/data/iam/upload-reservation/get-upload-reservation.js'
import { isUniqueViolation } from '#/db/errors.js'
import { requireSuperAdmin } from '#/guards.js'
import { MEDIA_CONTAINER_HEAD_BYTES } from '#/lib/constants.js'
import { log } from '#/lib/logger.js'
import { detectMediaContainer } from '#/lib/media-container.js'
import { paged } from '#/lib/paging.js'
import type { StoredObject } from '#/lib/storage-gateway.js'
import {
  nonNegativeIntSchema,
  normalizeLanguageCode,
  parseInput,
  positiveIntSchema,
  requiredObjectIdSchema,
  requiredUuidListSchema,
  requiredUuidSchema,
  uuidSchema,
} from '#/lib/validation.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import { callerMessage } from '#/server/rpc-errors.js'
import { auditActor } from '#/services/audit/index.js'
import { removeMediaFile } from '#/services/cinema-library/index.js'
import { finishUpload, type FinishedUpload } from '#/services/quotas/index.js'

import { DELETE_BATCH_MAX_IDS } from './constants.js'
import {
  createArtUrlSigner,
  mediaFileFilterFromWire,
  mediaFileToWire,
  releaseObjectsBestEffort,
  unsupportedMediaFormatError,
} from './convert.js'

const reservationIdSchema = requiredUuidSchema('reservation_id')
const objectIdSchema = requiredObjectIdSchema('object_id')
const hlsVideoReservationIdSchema = requiredUuidSchema(
  'hls_video_reservation_id',
)
const hlsVideoObjectIdSchema = requiredObjectIdSchema('hls_video_object_id')
const audioReservationIdSchema = requiredUuidSchema(
  'audio_tracks.reservation_id',
)
const audioObjectIdSchema = requiredObjectIdSchema('audio_tracks.object_id')
const mediaFileIdsSchema = requiredUuidListSchema(
  'media_file_ids',
  DELETE_BATCH_MAX_IDS,
)
const seriesIdSchema = requiredUuidSchema('series_id')
const streamIndexSchema = nonNegativeIntSchema('stream_index')
const channelsSchema = positiveIntSchema('channels')

async function finishSharedCinemaReservation(
  ctx: Pick<ModuleContext, 'db' | 'apps' | 'gateway'>,
  userId: string,
  reservationId: string,
  objectId: string,
): Promise<FinishedUpload> {
  const reservation = await getUploadReservation(ctx.db, reservationId)
  if (!reservation) {
    throw new ConnectError('no such reservation', Code.NotFound)
  }
  if (reservation.userId !== userId) {
    throw new ConnectError(
      'reservation belongs to someone else',
      Code.PermissionDenied,
    )
  }
  if (reservation.app !== 'cinema' || reservation.householdId !== null) {
    throw new ConnectError(
      'reservation must be a shared-library Cinema upload',
      Code.InvalidArgument,
    )
  }

  return finishUpload(ctx, { userId, reservationId, objectId })
}

async function inspectStoredVideo(
  ctx: Pick<ModuleContext, 'gateway'>,
  objectId: string,
): Promise<{ stored: StoredObject; container: MediaContainerValue }> {
  const [head, stored] = await Promise.all([
    ctx.gateway.readHead(objectId, MEDIA_CONTAINER_HEAD_BYTES),
    ctx.gateway.stat(objectId),
  ])
  if (!head || !stored) {
    throw new ConnectError(
      'object not found on the Storage Gateway',
      Code.NotFound,
    )
  }

  const detected = detectMediaContainer(head)
  if (!detected.ok) {
    throw unsupportedMediaFormatError(detected.detectedFormat)
  }

  return { stored, container: detected.container }
}

async function inspectStoredHlsVideo(
  ctx: Pick<ModuleContext, 'gateway'>,
  objectId: string,
): Promise<void> {
  const { container } = await inspectStoredVideo(ctx, objectId)
  if (container !== 'mp4') {
    throw new ConnectError(
      'hls_video_object_id must be an MP4 container',
      Code.InvalidArgument,
    )
  }
}

async function claimOptionalHlsVideoUpload(
  ctx: Pick<ModuleContext, 'db' | 'apps' | 'gateway'>,
  userId: string,
  rawReservationId: string,
  rawObjectId: string,
  releasable: Set<string>,
  disallowedObjectId?: string,
): Promise<string | null> {
  const hasReservation = rawReservationId.length > 0
  const hasObject = rawObjectId.length > 0
  if (!hasReservation && !hasObject) {
    return null
  }
  if (hasReservation !== hasObject) {
    throw new ConnectError(
      'hls_video_reservation_id and hls_video_object_id must both be provided or both be empty',
      Code.InvalidArgument,
    )
  }
  const reservationId = parseInput(
    hlsVideoReservationIdSchema,
    rawReservationId,
  )
  const objectId = parseInput(hlsVideoObjectIdSchema, rawObjectId)
  if (disallowedObjectId && objectId === disallowedObjectId) {
    throw new ConnectError(
      'hls_video_object_id cannot match object_id',
      Code.InvalidArgument,
    )
  }
  await finishSharedCinemaReservation(ctx, userId, reservationId, objectId)

  const [existingMediaFile, existingHlsVideo, existingSubtitle, existingAudio] =
    await Promise.all([
      getMediaFileByObjectId(ctx.db, objectId),
      getVideoVariantByObjectId(ctx.db, objectId),
      getSubtitleTrackByObjectId(ctx.db, objectId),
      getAudioTrackByObjectId(ctx.db, objectId),
    ])
  if (existingMediaFile) {
    throw new ConnectError(
      'HLS video object already belongs to a media file',
      Code.AlreadyExists,
    )
  }
  if (existingHlsVideo) {
    throw new ConnectError(
      'HLS video object already belongs to another media file',
      Code.AlreadyExists,
    )
  }
  if (existingSubtitle) {
    throw new ConnectError(
      'HLS video object already belongs to a subtitle track',
      Code.AlreadyExists,
    )
  }
  if (existingAudio) {
    throw new ConnectError(
      'HLS video object already belongs to an audio track',
      Code.AlreadyExists,
    )
  }
  releasable.add(objectId)
  return objectId
}

/**
 * Claims any newly uploaded audio track reservations and collects them so a later validation
 * error releases only objects this request claimed, never ones owned by other records.
 */
async function claimAudioTrackUploads(
  ctx: Pick<ModuleContext, 'db' | 'apps' | 'gateway'>,
  userId: string,
  tracks: readonly AudioTrackInput[],
  releasable: Set<string>,
): Promise<void> {
  for (const track of tracks) {
    const rawReservationId = track.reservationId.trim()
    const rawObjectId = track.objectId.trim()
    if (!rawObjectId) {
      continue
    }

    if (rawReservationId) {
      const reservationId = parseInput(
        audioReservationIdSchema,
        rawReservationId,
      )
      const objectId = parseInput(audioObjectIdSchema, rawObjectId)
      await finishSharedCinemaReservation(ctx, userId, reservationId, objectId)

      const [
        existingMediaFile,
        existingHlsVideo,
        existingSubtitle,
        existingAudio,
      ] = await Promise.all([
        getMediaFileByObjectId(ctx.db, objectId),
        getVideoVariantByObjectId(ctx.db, objectId),
        getSubtitleTrackByObjectId(ctx.db, objectId),
        getAudioTrackByObjectId(ctx.db, objectId),
      ])
      if (existingMediaFile || existingHlsVideo) {
        throw new ConnectError(
          'audio track object already belongs to a media file',
          Code.AlreadyExists,
        )
      }
      if (existingSubtitle) {
        throw new ConnectError(
          'audio track object already belongs to a subtitle track',
          Code.AlreadyExists,
        )
      }
      if (existingAudio) {
        throw new ConnectError(
          'audio track object already belongs to another audio track',
          Code.AlreadyExists,
        )
      }
      releasable.add(objectId)
    }
  }
}

async function validateAudioTracks(
  ctx: Pick<ModuleContext, 'db'>,
  tracks: readonly AudioTrackInput[],
  mainObjectId: string,
  hlsVideoObjectId?: string | null,
): Promise<NewAudioTrack[]> {
  const seenStreamIndices = new Set<number>()
  const seenObjectIds = new Set<string>()
  const normalized: NewAudioTrack[] = []

  for (const track of tracks) {
    const streamIndex = parseInput(streamIndexSchema, track.streamIndex)
    if (seenStreamIndices.has(streamIndex)) {
      throw new ConnectError(
        'duplicate audio track stream_index',
        Code.InvalidArgument,
      )
    }
    seenStreamIndices.add(streamIndex)

    const channels = parseInput(channelsSchema, track.channels)
    const language = normalizeLanguageCode(track.language)

    const rawReservationId = track.reservationId.trim()
    const rawObjectId = track.objectId.trim()
    if (rawReservationId && !rawObjectId) {
      throw new ConnectError(
        'audio track reservation_id requires object_id',
        Code.InvalidArgument,
      )
    }

    let trackObjectId: string | null = null
    if (rawObjectId) {
      trackObjectId = parseInput(audioObjectIdSchema, rawObjectId)
      if (trackObjectId === mainObjectId) {
        throw new ConnectError(
          'audio track object_id cannot match media file object_id',
          Code.InvalidArgument,
        )
      }
      if (hlsVideoObjectId && trackObjectId === hlsVideoObjectId) {
        throw new ConnectError(
          'audio track object_id cannot match hls_video_object_id',
          Code.InvalidArgument,
        )
      }
      if (seenObjectIds.has(trackObjectId)) {
        throw new ConnectError(
          'duplicate audio track object_id',
          Code.InvalidArgument,
        )
      }
      seenObjectIds.add(trackObjectId)

      const [
        claim,
        existingMediaFile,
        existingHlsVideo,
        existingSubtitle,
        existingAudio,
      ] = await Promise.all([
        getActiveObjectClaim(ctx.db, trackObjectId),
        getMediaFileByObjectId(ctx.db, trackObjectId),
        getVideoVariantByObjectId(ctx.db, trackObjectId),
        getSubtitleTrackByObjectId(ctx.db, trackObjectId),
        getAudioTrackByObjectId(ctx.db, trackObjectId),
      ])
      if (!claim) {
        throw new ConnectError(
          'audio track object claim not found',
          Code.NotFound,
        )
      }
      if (claim.app !== 'cinema') {
        throw new ConnectError(
          'audio track object is in another app namespace',
          Code.InvalidArgument,
        )
      }
      if (existingMediaFile || existingHlsVideo) {
        throw new ConnectError(
          'audio track object already belongs to a media file',
          Code.AlreadyExists,
        )
      }
      if (existingSubtitle) {
        throw new ConnectError(
          'audio track object already belongs to a subtitle track',
          Code.AlreadyExists,
        )
      }
      if (existingAudio) {
        throw new ConnectError(
          'audio track object already belongs to another audio track',
          Code.AlreadyExists,
        )
      }
      // Without a reservation the object is not a fresh upload, so an unrelated object such as
      // catalog art can never be adopted and later released.
      if (!rawReservationId) {
        throw new ConnectError(
          'audio track object_id requires reservation_id',
          Code.InvalidArgument,
        )
      }
    }

    normalized.push({
      streamIndex,
      language,
      label: track.label.trim(),
      codec: track.codec.trim(),
      channels,
      isDefault: track.isDefault,
      objectId: trackObjectId,
    })
  }

  return normalized
}

export const module: ApiModule = {
  name: 'cinema-library',
  rpc(router, ctx) {
    const artUrl = createArtUrlSigner(ctx)

    router.rpc(CinemaService.method.addMediaFile, async (req, call) => {
      const viewer = await requireSuperAdmin(call, ctx)
      const reservationId = parseInput(reservationIdSchema, req.reservationId)
      const objectId = parseInput(objectIdSchema, req.objectId)

      await finishSharedCinemaReservation(
        ctx,
        viewer.userId,
        reservationId,
        objectId,
      )

      const [existing, existingHlsVideo, existingSubtitle, existingAudio] =
        await Promise.all([
          getMediaFileByObjectId(ctx.db, objectId),
          getVideoVariantByObjectId(ctx.db, objectId),
          getSubtitleTrackByObjectId(ctx.db, objectId),
          getAudioTrackByObjectId(ctx.db, objectId),
        ])
      if (existing) {
        return { file: mediaFileToWire(existing) }
      }
      if (existingHlsVideo) {
        throw new ConnectError(
          'object already belongs to a media file',
          Code.AlreadyExists,
        )
      }
      if (existingSubtitle) {
        throw new ConnectError(
          'object already belongs to a subtitle track',
          Code.AlreadyExists,
        )
      }
      if (existingAudio) {
        throw new ConnectError(
          'object already belongs to an audio track',
          Code.AlreadyExists,
        )
      }

      const rawHlsRes = req.hlsVideoReservationId.trim()
      const rawHlsObj = req.hlsVideoObjectId.trim()
      const hasHlsRes = rawHlsRes.length > 0
      const hasHlsObj = rawHlsObj.length > 0

      const releasable = new Set<string>([objectId])
      let row
      try {
        let hlsVideoObjectId: string | null = null
        if (hasHlsRes && hasHlsObj && rawHlsObj !== objectId) {
          hlsVideoObjectId = await claimOptionalHlsVideoUpload(
            ctx,
            viewer.userId,
            rawHlsRes,
            rawHlsObj,
            releasable,
            objectId,
          )
        }
        await claimAudioTrackUploads(
          ctx,
          viewer.userId,
          req.audioTracks,
          releasable,
        )
        if (hasHlsRes !== hasHlsObj) {
          throw new ConnectError(
            'hls_video_reservation_id and hls_video_object_id must both be provided or both be empty',
            Code.InvalidArgument,
          )
        }
        if (hasHlsRes && hasHlsObj && rawHlsObj === objectId) {
          throw new ConnectError(
            'hls_video_object_id cannot match object_id',
            Code.InvalidArgument,
          )
        }

        const { stored, container } = await inspectStoredVideo(ctx, objectId)
        if (hlsVideoObjectId) {
          await inspectStoredHlsVideo(ctx, hlsVideoObjectId)
        }
        const normalizedTracks = await validateAudioTracks(
          ctx,
          req.audioTracks,
          objectId,
          hlsVideoObjectId,
        )

        row = await ctx.db.transaction(async (tx) => {
          const created = await createMediaFile(tx, {
            objectId,
            filename: stored.filename,
            container,
          })
          if (hlsVideoObjectId) {
            await createVideoVariant(tx, created.id, hlsVideoObjectId)
          }
          await createAudioTracks(tx, created.id, normalizedTracks)
          // Reads the size back so it adds up every object the file owns, not the MP4 alone.
          return (await getMediaFileById(tx, created.id))!
        })
      } catch (err) {
        if (isUniqueViolation(err)) {
          const raced = await getMediaFileByObjectId(ctx.db, objectId)
          if (raced) {
            return { file: mediaFileToWire(raced) }
          }
          await releaseObjectsBestEffort(ctx, [...releasable])
          throw new ConnectError(
            'object_id is already in use',
            Code.AlreadyExists,
          )
        }
        await releaseObjectsBestEffort(ctx, [...releasable])
        throw err
      }

      return { file: mediaFileToWire(row) }
    })

    router.rpc(CinemaService.method.listMediaFiles, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const filter = mediaFileFilterFromWire(req.filter)
      const query = req.query.trim() || undefined
      const seriesId = req.seriesId
        ? parseInput(seriesIdSchema, req.seriesId)
        : undefined
      const { rows, nextPageToken } = await paged(
        req,
        (after, limit) => {
          if (after) {
            parseInput(uuidSchema, after.id, 'page_token is not valid')
          }
          return getMediaFilePage(ctx.db, {
            filter,
            query,
            seriesId,
            after,
            limit,
          })
        },
        (d) => ({ createdAt: d.file.addedAt, id: d.file.id }),
      )
      return {
        files: rows.map((row) => mediaFileToWire(row, artUrl)),
        nextPageToken,
      }
    })

    router.rpc(CinemaService.method.deleteMediaFiles, async (req, call) => {
      const viewer = await requireSuperAdmin(call, ctx)
      const mediaFileIds = parseInput(mediaFileIdsSchema, req.mediaFileIds)
      const actor = auditActor(call.values, viewer)

      // One file at a time: each delete releases objects at the Gateway, which no transaction
      // can undo, so a failure is reported for that file and the rest still go.
      const deletedMediaFileIds: string[] = []
      const failures: { mediaFileId: string; message: string }[] = []
      for (const mediaFileId of mediaFileIds) {
        try {
          await removeMediaFile(ctx, mediaFileId, actor)
          deletedMediaFileIds.push(mediaFileId)
        } catch (err) {
          log().error(
            { err, media_file_id: mediaFileId },
            'failed to delete cinema media file',
          )
          failures.push({ mediaFileId, message: callerMessage(err) })
        }
      }
      return { deletedMediaFileIds, failures }
    })
  },
}
