import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CinemaService,
  type AudioTrackInput,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { createAudioTracks } from '#/data/cinema/audio/create-audio-tracks.js'
import {
  getAudioTrackByObjectId,
  listAudioTrackObjectIdsByMediaFileIds,
  listAudioTracksByMediaFileId,
} from '#/data/cinema/audio/get-audio-tracks.js'
import type { NewAudioTrack } from '#/data/cinema/audio/types.js'
import { replaceAudioTracks } from '#/data/cinema/audio/update-audio-tracks.js'
import { createMediaFile } from '#/data/cinema/media-file/create-media-file.js'
import { deleteMediaFile } from '#/data/cinema/media-file/delete-media-file.js'
import {
  getMediaFileById,
  getMediaFileByObjectId,
  getMediaFilePage,
} from '#/data/cinema/media-file/get-media-file.js'
import type { MediaContainerValue } from '#/data/cinema/media-file/types.js'
import {
  lockMediaFileById,
  updateMediaFileObjectId,
} from '#/data/cinema/media-file/update-media-file.js'
import {
  getSubtitleTrackByObjectId,
  listSubtitleObjectIdsByMediaFileId,
} from '#/data/cinema/subtitle/get-subtitle.js'
import { getActiveObjectClaim } from '#/data/iam/object-claim/get-object-claim.js'
import { getUploadReservation } from '#/data/iam/upload-reservation/get-upload-reservation.js'
import { isUniqueViolation } from '#/db/errors.js'
import { requireSuperAdmin } from '#/guards.js'
import { MEDIA_CONTAINER_HEAD_BYTES } from '#/lib/constants.js'
import { detectMediaContainer } from '#/lib/media-container.js'
import { paged } from '#/lib/paging.js'
import type { StoredObject } from '#/lib/storage-gateway.js'
import {
  nonNegativeIntSchema,
  normalizeLanguageCode,
  parseInput,
  positiveIntSchema,
  requiredObjectIdSchema,
  requiredUuidSchema,
  uuidSchema,
} from '#/lib/validation.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import {
  finishUpload,
  releaseObject,
  type FinishedUpload,
} from '#/services/quotas/index.js'

import {
  audioTrackToWire,
  createMediaUrlSigner,
  mediaFileFilterFromWire,
  mediaFileToWire,
  releaseObjectsBestEffort,
  unsupportedMediaFormatError,
} from './convert.js'

const reservationIdSchema = requiredUuidSchema('reservation_id')
const objectIdSchema = requiredObjectIdSchema('object_id')
const audioReservationIdSchema = requiredUuidSchema(
  'audio_tracks.reservation_id',
)
const audioObjectIdSchema = requiredObjectIdSchema('audio_tracks.object_id')
const mediaFileIdSchema = requiredUuidSchema('media_file_id')
const streamIndexSchema = nonNegativeIntSchema('stream_index')
const channelsSchema = positiveIntSchema('channels')

async function releaseObjects(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  objectIds: readonly string[],
): Promise<void> {
  await Promise.all(objectIds.map((id) => releaseObject(ctx, id)))
}

async function finishSharedCinemaReservation(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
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

/**
 * Claims any newly uploaded audio track reservations and collects unattached audio object IDs
 * so a later validation error releases them without touching objects owned by other records.
 */
async function claimAudioTrackUploads(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  userId: string,
  tracks: readonly AudioTrackInput[],
  releasable: Set<string>,
  currentMediaFileId?: string,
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

      const [existingMediaFile, existingSubtitle, existingAudio] =
        await Promise.all([
          getMediaFileByObjectId(ctx.db, objectId),
          getSubtitleTrackByObjectId(ctx.db, objectId),
          getAudioTrackByObjectId(ctx.db, objectId),
        ])
      if (existingMediaFile) {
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
      if (
        existingAudio &&
        existingAudio.mediaFileId !== currentMediaFileId
      ) {
        throw new ConnectError(
          'audio track object already belongs to another audio track',
          Code.AlreadyExists,
        )
      }
      if (!existingAudio) {
        releasable.add(objectId)
      }
      continue
    }

    const parsed = audioObjectIdSchema.safeParse(rawObjectId)
    if (!parsed.success) {
      continue
    }
    const [claim, existingMediaFile, existingSubtitle, existingAudio] =
      await Promise.all([
        getActiveObjectClaim(ctx.db, parsed.data),
        getMediaFileByObjectId(ctx.db, parsed.data),
        getSubtitleTrackByObjectId(ctx.db, parsed.data),
        getAudioTrackByObjectId(ctx.db, parsed.data),
      ])
    if (
      claim &&
      claim.app === 'cinema' &&
      !existingMediaFile &&
      !existingSubtitle &&
      !existingAudio
    ) {
      releasable.add(parsed.data)
    }
  }
}

async function validateAudioTracks(
  ctx: Pick<ModuleContext, 'db'>,
  tracks: readonly AudioTrackInput[],
  mainObjectId: string,
  currentMediaFileId?: string,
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
      if (seenObjectIds.has(trackObjectId)) {
        throw new ConnectError(
          'duplicate audio track object_id',
          Code.InvalidArgument,
        )
      }
      seenObjectIds.add(trackObjectId)

      const [claim, existingMediaFile, existingSubtitle, existingAudio] =
        await Promise.all([
          getActiveObjectClaim(ctx.db, trackObjectId),
          getMediaFileByObjectId(ctx.db, trackObjectId),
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
      if (existingMediaFile) {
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
      if (
        existingAudio &&
        existingAudio.mediaFileId !== currentMediaFileId
      ) {
        throw new ConnectError(
          'audio track object already belongs to another audio track',
          Code.AlreadyExists,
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
    const signMediaUrl = createMediaUrlSigner(ctx)

    router.rpc(CinemaService.method.addMediaFile, async (req, call) => {
      const viewer = await requireSuperAdmin(call, ctx)
      const reservationId = parseInput(reservationIdSchema, req.reservationId)
      const objectId = parseInput(objectIdSchema, req.objectId)

      const finished = await finishSharedCinemaReservation(
        ctx,
        viewer.userId,
        reservationId,
        objectId,
      )

      const [existing, existingSubtitle, existingAudio] = await Promise.all([
        getMediaFileByObjectId(ctx.db, objectId),
        getSubtitleTrackByObjectId(ctx.db, objectId),
        getAudioTrackByObjectId(ctx.db, objectId),
      ])
      if (existing) {
        return { file: mediaFileToWire(existing) }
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

      const releasable = new Set<string>([objectId])
      let row
      try {
        await claimAudioTrackUploads(
          ctx,
          viewer.userId,
          req.audioTracks,
          releasable,
        )
        const { stored, container } = await inspectStoredVideo(ctx, objectId)
        const normalizedTracks = await validateAudioTracks(
          ctx,
          req.audioTracks,
          objectId,
        )

        row = await ctx.db.transaction(async (tx) => {
          const created = await createMediaFile(tx, {
            objectId,
            filename: stored.filename,
            container,
          })
          await createAudioTracks(tx, created.id, normalizedTracks)
          return created
        })
      } catch (err) {
        if (isUniqueViolation(err)) {
          const raced = await getMediaFileByObjectId(ctx.db, objectId)
          if (raced) {
            return { file: mediaFileToWire(raced) }
          }
          await releaseObjectsBestEffort(ctx, [...releasable])
          throw new ConnectError(
            'audio track object_id is already in use',
            Code.AlreadyExists,
          )
        }
        await releaseObjectsBestEffort(ctx, [...releasable])
        throw err
      }

      return {
        file: mediaFileToWire({
          file: row,
          sizeBytes: finished.bytes,
          movie: null,
          episode: null,
          series: null,
        }),
      }
    })

    router.rpc(CinemaService.method.listMediaFiles, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const filter = mediaFileFilterFromWire(req.filter)
      const query = req.query.trim() || undefined
      const { rows, nextPageToken } = await paged(
        req,
        (after, limit) => {
          if (after) {
            parseInput(uuidSchema, after.id, 'page_token is not valid')
          }
          return getMediaFilePage(ctx.db, { filter, query, after, limit })
        },
        (d) => ({ createdAt: d.file.addedAt, id: d.file.id }),
      )
      return {
        files: rows.map(mediaFileToWire),
        nextPageToken,
      }
    })

    router.rpc(CinemaService.method.getMediaFileStream, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const mediaFileId = parseInput(mediaFileIdSchema, req.mediaFileId)

      const existing = await getMediaFileById(ctx.db, mediaFileId)
      if (!existing) {
        throw new ConnectError('media file not found', Code.NotFound)
      }

      const audioTracks = await listAudioTracksByMediaFileId(
        ctx.db,
        mediaFileId,
      )
      const signed = signMediaUrl(existing.file.objectId)
      return {
        url: signed.url,
        expiresAt: timestampFromDate(signed.expiresAt),
        audioTracks: audioTracks.map(audioTrackToWire),
      }
    })

    router.rpc(CinemaService.method.updateMediaFileAudio, async (req, call) => {
      const viewer = await requireSuperAdmin(call, ctx)
      const mediaFileId = parseInput(mediaFileIdSchema, req.mediaFileId)
      const rawReservationId = req.reservationId.trim()
      const rawObjectId = req.objectId.trim()
      const hasReservation = rawReservationId.length > 0
      const hasObject = rawObjectId.length > 0
      const releasable = new Set<string>()

      if (hasReservation !== hasObject) {
        try {
          await claimAudioTrackUploads(
            ctx,
            viewer.userId,
            req.audioTracks,
            releasable,
            mediaFileId,
          )
        } catch {
          // Surface the reservation/object pairing error after releasing claimed audio uploads.
        }
        if (releasable.size > 0) {
          await releaseObjectsBestEffort(ctx, [...releasable])
        }
        throw new ConnectError(
          'reservation_id and object_id must both be provided or both be empty',
          Code.InvalidArgument,
        )
      }

      let swappedObjectId: string | null = null
      if (hasReservation && hasObject) {
        const reservationId = parseInput(reservationIdSchema, rawReservationId)
        const objectId = parseInput(objectIdSchema, rawObjectId)
        await finishSharedCinemaReservation(
          ctx,
          viewer.userId,
          reservationId,
          objectId,
        )

        const [existingMediaFile, existingSubtitle, existingAudio] =
          await Promise.all([
            getMediaFileByObjectId(ctx.db, objectId),
            getSubtitleTrackByObjectId(ctx.db, objectId),
            getAudioTrackByObjectId(ctx.db, objectId),
          ])
        if (existingMediaFile && existingMediaFile.file.id !== mediaFileId) {
          throw new ConnectError(
            'object already belongs to another media file',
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
        if (!existingMediaFile) {
          releasable.add(objectId)
        }
        swappedObjectId = objectId
      }

      let txResult
      try {
        await claimAudioTrackUploads(
          ctx,
          viewer.userId,
          req.audioTracks,
          releasable,
          mediaFileId,
        )

        let newVideo: {
          objectId: string
          container: MediaContainerValue
        } | null = null
        if (swappedObjectId) {
          const { container } = await inspectStoredVideo(ctx, swappedObjectId)
          newVideo = { objectId: swappedObjectId, container }
        }

        const existing = await getMediaFileById(ctx.db, mediaFileId)
        if (!existing) {
          throw new ConnectError('media file not found', Code.NotFound)
        }

        const mainObjectId = newVideo?.objectId ?? existing.file.objectId
        const normalizedTracks = await validateAudioTracks(
          ctx,
          req.audioTracks,
          mainObjectId,
          mediaFileId,
        )

        try {
          txResult = await ctx.db.transaction(async (tx) => {
            const locked = await lockMediaFileById(tx, mediaFileId)
            if (!locked) {
              throw new ConnectError('media file not found', Code.NotFound)
            }
            const oldVideoObjectId =
              newVideo && locked.objectId !== newVideo.objectId
                ? locked.objectId
                : null
            const oldAudioObjectIds =
              await listAudioTrackObjectIdsByMediaFileIds(tx, [mediaFileId])

            if (newVideo) {
              await updateMediaFileObjectId(
                tx,
                mediaFileId,
                newVideo.objectId,
                newVideo.container,
              )
            }
            await replaceAudioTracks(tx, mediaFileId, normalizedTracks)

            const [refreshed, audioTracks] = await Promise.all([
              getMediaFileById(tx, mediaFileId),
              listAudioTracksByMediaFileId(tx, mediaFileId),
            ])
            if (!refreshed) {
              throw new ConnectError('media file not found', Code.NotFound)
            }
            return {
              refreshed,
              audioTracks,
              oldVideoObjectId,
              oldAudioObjectIds,
            }
          })
        } catch (err) {
          if (isUniqueViolation(err)) {
            throw new ConnectError(
              'object_id is already in use',
              Code.AlreadyExists,
            )
          }
          throw err
        }
      } catch (err) {
        if (releasable.size > 0) {
          await releaseObjectsBestEffort(ctx, [...releasable])
        }
        throw err
      }

      const retainedAudioObjectIds = new Set(
        txResult.audioTracks.flatMap((track) =>
          track.objectId ? [track.objectId] : [],
        ),
      )
      const replacedObjectIds: string[] = []
      if (txResult.oldVideoObjectId) {
        replacedObjectIds.push(txResult.oldVideoObjectId)
      }
      for (const oldAudioId of txResult.oldAudioObjectIds) {
        if (!retainedAudioObjectIds.has(oldAudioId)) {
          replacedObjectIds.push(oldAudioId)
        }
      }
      if (replacedObjectIds.length > 0) {
        await releaseObjectsBestEffort(ctx, replacedObjectIds)
      }

      return {
        file: mediaFileToWire(txResult.refreshed),
        audioTracks: txResult.audioTracks.map(audioTrackToWire),
      }
    })

    router.rpc(CinemaService.method.deleteMediaFile, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const mediaFileId = parseInput(mediaFileIdSchema, req.mediaFileId)

      const existing = await getMediaFileById(ctx.db, mediaFileId)
      if (!existing) {
        return {}
      }

      const initialSubtitles = await listSubtitleObjectIdsByMediaFileId(
        ctx.db,
        mediaFileId,
      )
      const released = new Set<string>()
      // Release objects before deleting the row so a failed Gateway delete stays retryable.
      for (const subtitleObjectId of initialSubtitles) {
        await releaseObject(ctx, subtitleObjectId)
        released.add(subtitleObjectId)
      }
      const audioObjectIds = await listAudioTrackObjectIdsByMediaFileIds(
        ctx.db,
        [mediaFileId],
      )
      await releaseObjects(ctx, [existing.file.objectId, ...audioObjectIds])

      // Lock the media file row while deleting so any subtitle added concurrently is caught.
      const lateSubtitles = await ctx.db.transaction(async (tx) => {
        const locked = await lockMediaFileById(tx, mediaFileId)
        if (!locked) {
          return []
        }
        const remaining = await listSubtitleObjectIdsByMediaFileId(
          tx,
          mediaFileId,
        )
        await deleteMediaFile(tx, mediaFileId)
        return remaining.filter((id) => !released.has(id))
      })

      if (lateSubtitles.length > 0) {
        await releaseObjectsBestEffort(ctx, lateSubtitles)
      }
      return {}
    })
  },
}
