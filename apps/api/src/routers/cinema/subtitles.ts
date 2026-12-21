import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  getMediaFileById,
  getMediaFileByObjectId,
} from '#/data/cinema/media-file/get-media-file.js'
import { createPendingReleases } from '#/data/cinema/pending-release/create-pending-release.js'
import { createSubtitleTrack } from '#/data/cinema/subtitle/create-subtitle.js'
import { deleteSubtitleTrack } from '#/data/cinema/subtitle/delete-subtitle.js'
import {
  getSubtitleTrackById,
  getSubtitleTrackByObjectId,
  listActiveSubtitleTracksByMediaFileId,
} from '#/data/cinema/subtitle/get-subtitle.js'
import { getVideoVariantByObjectId } from '#/data/cinema/video-variant/get-video-variant.js'
import { getUploadReservation } from '#/data/iam/upload-reservation/get-upload-reservation.js'
import { isForeignKeyViolation, isUniqueViolation } from '#/db/errors.js'
import { requireSuperAdmin } from '#/guards.js'
import {
  parseInput,
  requiredObjectIdSchema,
  requiredUuidSchema,
} from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'
import { finishUpload, releaseObject } from '#/services/quotas/index.js'
import { z } from 'zod'

import {
  SUBTITLE_LABEL_MAX_LENGTH,
  SUBTITLE_MAX_BYTES,
  SUBTITLE_RELEASE_DELAY_MS,
} from './constants.js'
import { createMediaUrlSigner, subtitleTrackToWire } from './convert.js'
import {
  isValidWebVtt,
  isWebVttMimeType,
  normalizeSubtitleLanguage,
} from './subtitle-validation.js'

const mediaFileIdSchema = requiredUuidSchema('media_file_id')
const reservationIdSchema = requiredUuidSchema('reservation_id')
const objectIdSchema = requiredObjectIdSchema('object_id')
const subtitleTrackIdSchema = requiredUuidSchema('subtitle_track_id')
const subtitleLabelSchema = z
  .string()
  .trim()
  .max(
    SUBTITLE_LABEL_MAX_LENGTH,
    `label must be at most ${SUBTITLE_LABEL_MAX_LENGTH} characters`,
  )

const MEDIA_FILE_FK_CONSTRAINTS = new Set([
  'subtitle_tracks_media_file_id_media_files_id_fk',
])

export const module: ApiModule = {
  name: 'cinema-subtitles',
  rpc(router, ctx) {
    const signMediaUrl = createMediaUrlSigner(ctx)

    router.rpc(CinemaService.method.addSubtitleTrack, async (req, call) => {
      const viewer = await requireSuperAdmin(call, ctx)
      const mediaFileId = parseInput(mediaFileIdSchema, req.mediaFileId)
      const reservationId = parseInput(reservationIdSchema, req.reservationId)
      const objectId = parseInput(objectIdSchema, req.objectId)
      const label = parseInput(subtitleLabelSchema, req.label)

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

      // Finish and verify ownership of the upload before any validation error can release it.
      await finishUpload(ctx, {
        userId: viewer.userId,
        reservationId,
        objectId,
      })

      const [existingTrack, existingMediaFile, existingVariant] =
        await Promise.all([
          getSubtitleTrackByObjectId(ctx.db, objectId),
          getMediaFileByObjectId(ctx.db, objectId),
          getVideoVariantByObjectId(ctx.db, objectId),
        ])
      if (existingTrack) {
        if (existingTrack.mediaFileId === mediaFileId) {
          return {
            track: subtitleTrackToWire(
              existingTrack,
              signMediaUrl(existingTrack.objectId),
            ),
          }
        }
        throw new ConnectError(
          'object already belongs to another subtitle track',
          Code.AlreadyExists,
        )
      }
      if (existingMediaFile || existingVariant) {
        throw new ConnectError(
          'object already belongs to a media file',
          Code.AlreadyExists,
        )
      }

      const normalizedLanguage = normalizeSubtitleLanguage(req.language)
      if (!normalizedLanguage.ok) {
        await releaseObject(ctx, objectId)
        throw new ConnectError(
          'language is not a valid BCP-47 or ISO 639-2 language code',
          Code.InvalidArgument,
        )
      }

      const mediaFile = await getMediaFileById(ctx.db, mediaFileId)
      if (!mediaFile) {
        await releaseObject(ctx, objectId)
        throw new ConnectError('media file not found', Code.NotFound)
      }

      const stored = await ctx.gateway.stat(objectId)
      if (!stored) {
        await releaseObject(ctx, objectId)
        throw new ConnectError(
          'object not found on the Storage Gateway',
          Code.NotFound,
        )
      }
      if (!isWebVttMimeType(stored.mimeType)) {
        await releaseObject(ctx, objectId)
        throw new ConnectError(
          'subtitle object must have MIME type text/vtt',
          Code.InvalidArgument,
        )
      }
      if (
        stored.sizeBytes <= 0n ||
        stored.sizeBytes > BigInt(SUBTITLE_MAX_BYTES)
      ) {
        await releaseObject(ctx, objectId)
        throw new ConnectError(
          `subtitle file must be between 1 byte and ${SUBTITLE_MAX_BYTES} bytes`,
          Code.InvalidArgument,
        )
      }

      const bytes = await ctx.gateway.readHead(
        objectId,
        Number(stored.sizeBytes),
      )
      if (!bytes || bytes.byteLength !== Number(stored.sizeBytes)) {
        await releaseObject(ctx, objectId)
        throw new ConnectError(
          'object not found on the Storage Gateway',
          Code.NotFound,
        )
      }
      if (!isValidWebVtt(bytes)) {
        await releaseObject(ctx, objectId)
        throw new ConnectError(
          'subtitle file must be valid UTF-8 WebVTT',
          Code.InvalidArgument,
        )
      }

      let row
      try {
        row = await createSubtitleTrack(ctx.db, {
          mediaFileId,
          objectId,
          language: normalizedLanguage.language,
          label,
          isDefault: req.isDefault,
          isForced: req.isForced,
          source: req.fromDownload ? 'download' : 'manual',
        })
      } catch (err) {
        if (isUniqueViolation(err)) {
          const raced = await getSubtitleTrackByObjectId(ctx.db, objectId)
          if (raced) {
            if (raced.mediaFileId === mediaFileId) {
              return {
                track: subtitleTrackToWire(raced, signMediaUrl(raced.objectId)),
              }
            }
            throw new ConnectError(
              'object already belongs to another subtitle track',
              Code.AlreadyExists,
            )
          }
          if (
            (await getMediaFileByObjectId(ctx.db, objectId)) ||
            (await getVideoVariantByObjectId(ctx.db, objectId))
          ) {
            throw new ConnectError(
              'object already belongs to a media file',
              Code.AlreadyExists,
            )
          }
        }
        if (isForeignKeyViolation(err, MEDIA_FILE_FK_CONSTRAINTS)) {
          await releaseObject(ctx, objectId)
          throw new ConnectError('media file not found', Code.NotFound)
        }
        throw err
      }

      return {
        track: subtitleTrackToWire(row, signMediaUrl(row.objectId)),
      }
    })

    router.rpc(CinemaService.method.listSubtitleTracks, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const mediaFileId = parseInput(mediaFileIdSchema, req.mediaFileId)

      const mediaFile = await getMediaFileById(ctx.db, mediaFileId)
      if (!mediaFile) {
        throw new ConnectError('media file not found', Code.NotFound)
      }

      const tracks = await listActiveSubtitleTracksByMediaFileId(
        ctx.db,
        mediaFileId,
      )
      return {
        tracks: tracks.map((track) =>
          subtitleTrackToWire(track, signMediaUrl(track.objectId)),
        ),
      }
    })

    router.rpc(CinemaService.method.deleteSubtitleTrack, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const subtitleTrackId = parseInput(
        subtitleTrackIdSchema,
        req.subtitleTrackId,
      )

      const existing = await getSubtitleTrackById(ctx.db, subtitleTrackId)
      if (!existing) {
        return {}
      }

      // Open masters still link the object, so it is released only once their links expire.
      await ctx.db.transaction(async (tx) => {
        await deleteSubtitleTrack(tx, subtitleTrackId)
        await createPendingReleases(
          tx,
          [existing.objectId],
          new Date(Date.now() + SUBTITLE_RELEASE_DELAY_MS),
        )
      })
      return {}
    })
  },
}
