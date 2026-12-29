import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getMediaFilePage } from '#/data/cinema/media-file/get-media-file.js'
import { requireSuperAdmin } from '#/guards.js'
import { log } from '#/lib/logger.js'
import { paged } from '#/lib/paging.js'
import {
  parseInput,
  requiredUuidListSchema,
  requiredUuidSchema,
  uuidSchema,
} from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'
import { callerMessage } from '#/server/rpc-errors.js'
import { auditActor } from '#/services/audit/index.js'
import { removeMediaFile } from '#/services/cinema-library/index.js'

import { DELETE_BATCH_MAX_IDS } from './constants.js'
import {
  createArtUrlSigner,
  mediaFileFilterFromWire,
  mediaFileToWire,
} from './convert.js'

const mediaFileIdsSchema = requiredUuidListSchema(
  'media_file_ids',
  DELETE_BATCH_MAX_IDS,
)
const seriesIdSchema = requiredUuidSchema('series_id')

export const module: ApiModule = {
  name: 'cinema-library',
  rpc(router, ctx) {
    const artUrl = createArtUrlSigner(ctx)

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
