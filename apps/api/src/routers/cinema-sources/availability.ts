import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import type { SourceRow } from '#/data/cinema/source/types.js'
import { requireSuperAdmin } from '#/guards.js'
import { rankCandidates, type AddonCandidate } from '#/lib/addons/index.js'
import {
  requireCinemaAccess,
  withCatalogErrors,
} from '#/routers/cinema/convert.js'
import type { ApiModule } from '#/server/modules.js'
import {
  candidateContextFor,
  fetchSourceStreams,
  loadQualitySettings,
  rankingRulesFor,
  tmdbClientFor,
} from '#/services/cinema-sources/index.js'

import {
  rankingToWire,
  requestModeFromWire,
  sourceTargetFromWire,
} from './convert.js'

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
        const mode = requestModeFromWire(req.mode)
        const results =
          (await withCatalogErrors(() => fetchSourceStreams(ctx, target))) ?? []
        const sourceOf = new Map<AddonCandidate, SourceRow>()
        for (const r of results) {
          for (const candidate of r.candidates) {
            sourceOf.set(candidate, r.source)
          }
        }
        if (sourceOf.size === 0) {
          return { candidates: [] }
        }
        // Ranks with the same context a job in this mode would get from the candidate worker.
        const settings = await loadQualitySettings(ctx.db)
        const context = await withCatalogErrors(() =>
          candidateContextFor(
            ctx.db,
            tmdbClientFor(ctx),
            target,
            rankingRulesFor(mode, settings),
          ),
        )
        const ranking = rankCandidates([...sourceOf.keys()], context)
        return { candidates: rankingToWire(ranking, sourceOf) }
      },
    )
  },
}
