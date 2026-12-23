import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { getDownloadJobInFlightBytes } from '#/data/cinema/download-job/get-download-job-in-flight-bytes.js'
import { getEvictionPage } from '#/data/cinema/eviction/get-eviction-page.js'
import { listStoredMediaFileObjects } from '#/data/cinema/media-file/get-media-file-objects.js'
import { requireSuperAdmin } from '#/guards.js'
import { paged } from '#/lib/paging.js'
import {
  parseInput,
  parseNonNegativeBigint,
  uuidSchema,
} from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'
import { auditActor } from '#/services/audit/index.js'
import {
  getCopiesInFlightBytes,
  getCopyStats,
} from '#/services/cinema-library/index.js'
import {
  getCinemaLibraryStorage,
  setCinemaLibraryCap,
} from '#/services/quotas/index.js'

import {
  copyStatsToWire,
  evictionToWire,
  libraryStorageToWire,
  mediaFileStorageToWire,
} from './convert.js'

export const module: ApiModule = {
  name: 'cinema-sources-storage',
  // Downloads with no stored file yet, and copies finished downloads will still add, count
  // toward the shared library cap.
  appData: {
    app: 'cinema',
    sharedLibraryInFlightBytes: async (db) =>
      (await getDownloadJobInFlightBytes(db)) +
      (await getCopiesInFlightBytes(db)),
  },
  rpc(router, ctx) {
    router.rpc(
      CinemaSourcesService.method.getLibraryStorage,
      async (_req, call) => {
        await requireSuperAdmin(call, ctx)
        const storage = await getCinemaLibraryStorage(ctx)
        return { storage: libraryStorageToWire(storage) }
      },
    )

    router.rpc(
      CinemaSourcesService.method.setLibraryStorageCap,
      async (req, call) => {
        const viewer = await requireSuperAdmin(call, ctx)
        const capBytes =
          req.capBytes === undefined
            ? null
            : parseNonNegativeBigint(req.capBytes, 'cap_bytes')
        const storage = await setCinemaLibraryCap(
          ctx,
          capBytes,
          auditActor(call.values, viewer),
        )
        return { storage: libraryStorageToWire(storage) }
      },
    )

    router.rpc(CinemaSourcesService.method.getCopyStats, async (_req, call) => {
      await requireSuperAdmin(call, ctx)
      return copyStatsToWire(await getCopyStats(ctx.db))
    })

    router.rpc(
      CinemaSourcesService.method.getMediaFileStorage,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const objects = await listStoredMediaFileObjects(
          ctx.db,
          req.mediaFileId,
        )
        if (objects.length === 0) {
          throw new ConnectError('media file not found', Code.NotFound)
        }
        return mediaFileStorageToWire(objects)
      },
    )

    router.rpc(CinemaSourcesService.method.listEvictions, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const query = req.query.trim() || undefined
      const { rows, nextPageToken } = await paged(
        req,
        (after, limit) => {
          if (after) {
            parseInput(uuidSchema, after.id, 'page_token is not valid')
          }
          return getEvictionPage(ctx.db, { query, after, limit })
        },
        (item) => ({
          createdAt: item.eviction.evictedAt,
          id: item.eviction.id,
        }),
      )
      return { evictions: rows.map(evictionToWire), nextPageToken }
    })
  },
}
