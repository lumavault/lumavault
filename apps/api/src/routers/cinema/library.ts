import { Code, ConnectError } from '@connectrpc/connect'
import {
  CinemaService,
  type AudioTrackInput,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { createAudioTracks } from '#/data/cinema/audio/create-audio-tracks.js'
import { listAudioTrackObjectIdsByMediaFileIds } from '#/data/cinema/audio/get-audio-tracks.js'
import type { NewAudioTrack } from '#/data/cinema/audio/types.js'
import { createMediaFile } from '#/data/cinema/media-file/create-media-file.js'
import { deleteMediaFile } from '#/data/cinema/media-file/delete-media-file.js'
import {
  getMediaFileById,
  getMediaFileByObjectId,
  getMediaFilePage,
} from '#/data/cinema/media-file/get-media-file.js'
import { lockMediaFileById } from '#/data/cinema/media-file/update-media-file.js'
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
import { finishUpload, releaseObject } from '#/services/quotas/index.js'

import {
  mediaFileFilterFromWire,
  mediaFileToWire,
  releaseObjectsBestEffort,
  unsupportedMediaFormatError,
} from './convert.js'

const reservationIdSchema = requiredUuidSchema('reservation_id')
const objectIdSchema = requiredObjectIdSchema('object_id')
const audioObjectIdSchema = requiredObjectIdSchema('audio_tracks.object_id')
const mediaFileIdSchema = requiredUuidSchema('media_file_id')
const streamIndexSchema = nonNegativeIntSchema('stream_index')
const channelsSchema = positiveIntSchema('channels')

function collectAudioObjectIdsForRelease(
  tracks: readonly AudioTrackInput[],
  mainObjectId: string,
): string[] {
  const seen = new Set<string>()
  for (const track of tracks) {
    const parsed = audioObjectIdSchema.safeParse(track.objectId)
    if (parsed.success && parsed.data !== mainObjectId) {
      seen.add(parsed.data)
    }
  }
  return [...seen]
}

async function releaseObjects(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  objectIds: readonly string[],
): Promise<void> {
  await Promise.all(objectIds.map((id) => releaseObject(ctx, id)))
}

async function validateAudioTracks(
  ctx: Pick<ModuleContext, 'db'>,
  tracks: readonly AudioTrackInput[],
  mainObjectId: string,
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

    let trackObjectId: string | null = null
    if (track.objectId.trim()) {
      trackObjectId = parseInput(audioObjectIdSchema, track.objectId)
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

      const claim = await getActiveObjectClaim(ctx.db, trackObjectId)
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
    router.rpc(CinemaService.method.addMediaFile, async (req, call) => {
      const viewer = await requireSuperAdmin(call, ctx)
      const reservationId = parseInput(reservationIdSchema, req.reservationId)
      const objectId = parseInput(objectIdSchema, req.objectId)

      const reservation = await getUploadReservation(ctx.db, reservationId)
      if (!reservation) {
        throw new ConnectError('no such reservation', Code.NotFound)
      }
      if (reservation.userId !== viewer.userId) {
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

      const finished = await finishUpload(ctx, {
        userId: viewer.userId,
        reservationId,
        objectId,
      })

      const [existing, existingSubtitle] = await Promise.all([
        getMediaFileByObjectId(ctx.db, objectId),
        getSubtitleTrackByObjectId(ctx.db, objectId),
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

      const audioObjectIdsToRelease = collectAudioObjectIdsForRelease(
        req.audioTracks,
        objectId,
      )

      const [head, stored] = await Promise.all([
        ctx.gateway.readHead(objectId, MEDIA_CONTAINER_HEAD_BYTES),
        ctx.gateway.stat(objectId),
      ])
      if (!head || !stored) {
        await releaseObjects(ctx, [objectId, ...audioObjectIdsToRelease])
        throw new ConnectError(
          'object not found on the Storage Gateway',
          Code.NotFound,
        )
      }

      const detected = detectMediaContainer(head)
      if (!detected.ok) {
        await releaseObjects(ctx, [objectId, ...audioObjectIdsToRelease])
        throw unsupportedMediaFormatError(detected.detectedFormat)
      }

      let normalizedTracks: NewAudioTrack[]
      try {
        normalizedTracks = await validateAudioTracks(
          ctx,
          req.audioTracks,
          objectId,
        )
      } catch (err) {
        await releaseObjects(ctx, [objectId, ...audioObjectIdsToRelease])
        throw err
      }

      let row
      try {
        row = await ctx.db.transaction(async (tx) => {
          const created = await createMediaFile(tx, {
            objectId,
            filename: stored.filename,
            container: detected.container,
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
          await releaseObject(ctx, objectId)
          throw new ConnectError(
            'audio track object_id is already in use',
            Code.AlreadyExists,
          )
        }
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
