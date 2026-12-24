import { Code, ConnectError } from '@connectrpc/connect'
import {
  CinemaSourcesService,
  RequestMode,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { getDownloadJobById } from '#/data/cinema/download-job/get-download-job-by-id.js'
import { downloadJobTarget } from '#/data/cinema/download-job/get-download-job.js'
import type { SourceRow } from '#/data/cinema/source/types.js'
import { requireSuperAdmin } from '#/guards.js'
import { rankCandidates, type AddonCandidate } from '#/lib/addons/index.js'
import { parseInput, requiredUuidSchema } from '#/lib/validation.js'
import {
  requireCinemaAccess,
  withCatalogErrors,
} from '#/routers/cinema/convert.js'
import type { ApiModule } from '#/server/modules.js'
import {
  candidateContextFor,
  fetchSourceStreams,
  loadQualitySettings,
  rankingRulesForClass,
  tmdbClientFor,
} from '#/services/cinema-sources/index.js'

import {
  jobKindFromWire,
  rankingToWire,
  requestModeFromWire,
  sourceTargetFromWire,
} from './convert.js'

const jobIdSchema = requiredUuidSchema('job_id')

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
        const job = await getDownloadJobById(
          ctx.db,
          parseInput(jobIdSchema, req.jobId),
        )
        if (!job) {
          throw new ConnectError('no such download job', Code.NotFound)
        }
        const target = downloadJobTarget(job)
        const jobClass = {
          kind: jobKindFromWire(req.kind) ?? job.kind,
          mode:
            req.mode === RequestMode.UNSPECIFIED
              ? job.mode
              : requestModeFromWire(req.mode),
        }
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
        // Ranks with the context a job of this class would get now, and this job's audio choice.
        const settings = await loadQualitySettings(ctx.db)
        const rules = await rankingRulesForClass(
          ctx.db,
          jobClass,
          target,
          settings,
        )
        const context = await withCatalogErrors(() =>
          candidateContextFor(
            ctx.db,
            tmdbClientFor(ctx),
            target,
            { preset: rules.preset },
            job,
          ),
        )
        const ranking = rankCandidates([...sourceOf.keys()], {
          ...context,
          runtimeMinutes: rules.runtimeMinutes ?? context.runtimeMinutes,
        })
        return { candidates: rankingToWire(ranking, sourceOf) }
      },
    )
  },
}
