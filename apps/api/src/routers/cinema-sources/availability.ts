import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { requireSuperAdmin } from '#/guards.js'
import {
  requireCinemaAccess,
  withCatalogErrors,
} from '#/routers/cinema/convert.js'
import type { ApiModule } from '#/server/modules.js'
import { fetchSourceStreams } from '#/services/cinema-sources/index.js'

import { candidateToWire, sourceTargetFromWire } from './convert.js'

export const module: ApiModule = {
  name: 'cinema-sources-availability',
  rpc(router, ctx) {
    router.rpc(
      CinemaSourcesService.method.checkRequestable,
      async (req, call) => {
        await requireCinemaAccess(call, ctx)
        const target = sourceTargetFromWire(req.target)
        const results =
          (await withCatalogErrors(() => fetchSourceStreams(ctx, target))) ?? []
        // Only yes or no leaves the server: no source names, stream titles, or links.
        return {
          requestable: results.some((r) => r.candidates.length > 0),
        }
      },
    )

    router.rpc(
      CinemaSourcesService.method.listCandidates,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const target = sourceTargetFromWire(req.target)
        const results =
          (await withCatalogErrors(() => fetchSourceStreams(ctx, target))) ?? []
        return {
          candidates: results.flatMap((r) =>
            r.candidates.map((c) => ({
              candidate: candidateToWire(r.source, c),
            })),
          ),
        }
      },
    )
  },
}
