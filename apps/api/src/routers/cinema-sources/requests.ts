import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import {
  downloadJobTarget,
  getActiveDownloadJob,
  getLatestDownloadJobs,
} from '#/data/cinema/download-job/get-download-job.js'
import { isRelayMode } from '#/data/cinema/download-job/modes.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import {
  raiseDownloadJobPriority,
  raiseDownloadJobToRelayMode,
} from '#/data/cinema/download-job/update-download-job.js'
import { createOrRaiseRequest } from '#/data/cinema/request/create-request.js'
import { getJobIdsWithViewerRequests } from '#/data/cinema/request/get-request.js'
import type { DbOrTx } from '#/db/index.js'
import { parseInput, positiveIntSchema } from '#/lib/validation.js'
import { createCatalogImageUrlSigner } from '#/routers/cinema/catalog-images.js'
import {
  catalogSeasonToWire,
  catalogSeriesToWire,
  requireCinemaAccess,
  withCatalogErrors,
} from '#/routers/cinema/convert.js'
import type { ApiModule } from '#/server/modules.js'
import { resolveTmdb } from '#/services/cinema-library/index.js'
import { getCinemaLibraryStorage } from '#/services/quotas/index.js'
import { chooseCandidatesForJob } from '#/workers/cinema-sources-jobs/index.js'

import {
  activeJobModeToWire,
  downloadTargetToWire,
  libraryFullError,
  requestModeFromWire,
  requestModeToWire,
  requestPriorityToWire,
  requestStatusToWire,
  requestTargetFromWire,
  sourceTargetFromWire,
} from './convert.js'
import {
  inLibraryKeys,
  planRequest,
  targetKey,
  type PlannedRequest,
} from './request-plan.js'

const tmdbSeriesIdSchema = positiveIntSchema('tmdb_series_id')

// Joins the title's active job or queues one, then records the request with its origin and logs
// it on the job. When the active job finishes between the insert and the read, the second pass
// queues a new one. A Play now or Wait for quality request makes a joined When ready job that
// mode; a job already in a relay mode keeps it, and the viewer watches what it serves. The
// returned row reflects that.
async function joinOrQueueJob(
  tx: DbOrTx,
  userId: string,
  job: PlannedRequest,
): Promise<DownloadJobRow> {
  for (let pass = 0; pass < 2; pass++) {
    const created = await createDownloadJobIfNoneActive(tx, job)
    const row = created ?? (await getActiveDownloadJob(tx, job.target))
    if (row) {
      await raiseDownloadJobPriority(tx, row.id, job.priority)
      const raised = isRelayMode(job.mode)
        ? await raiseDownloadJobToRelayMode(tx, row.id, job.mode)
        : null
      await createOrRaiseRequest(tx, {
        userId,
        jobId: row.id,
        priority: job.priority,
        mode: job.mode,
        origin: job.origin,
      })
      await createDownloadJobEvents(tx, [
        {
          jobId: row.id,
          kind: created ? 'requested' : 'joined',
          details: {
            mode: requestModeToWire(job.mode),
            priority: requestPriorityToWire(job.priority),
            automatic: job.origin !== 'viewer',
          },
          userId,
        },
      ])
      return raised ?? row
    }
  }
  throw new ConnectError('could not queue the title, try again', Code.Aborted)
}

export const module: ApiModule = {
  name: 'cinema-sources-requests',
  rpc(router, ctx) {
    router.rpc(CinemaSourcesService.method.requestTitle, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const target = requestTargetFromWire(req.target)
      const mode = requestModeFromWire(req.mode)
      const jobs = await planRequest(ctx, target, viewer.userId, mode)
      // Soft cap: a full library refuses the whole request, including any auto-queued next
      // episode. Jobs already queued still run, and the eviction worker frees space.
      const storage = await getCinemaLibraryStorage(ctx)
      if (storage.capBytes !== null && storage.usedBytes >= storage.capBytes) {
        throw libraryFullError()
      }

      // Jobs are taken in title order, so concurrent requests lock rows in the same order.
      const rows = await ctx.db.transaction(async (tx) => {
        const joined: DownloadJobRow[] = []
        for (const job of jobs) {
          joined.push(await joinOrQueueJob(tx, viewer.userId, job))
        }
        return joined
      })
      // A Play now or Wait for quality job gets its candidates now rather than on the worker's
      // next pass. The reply does not wait for the sources; the worker retries anything that
      // fails here.
      for (const row of rows) {
        if (
          isRelayMode(row.mode) &&
          row.status === 'queued' &&
          !row.candidates
        ) {
          void chooseCandidatesForJob(ctx, row).catch((err: unknown) =>
            console.error('cinema relay candidate choice failed', err),
          )
        }
      }
      // Titles queued for the viewer, such as the next episode, stay out of the reply.
      return {
        titles: jobs.flatMap((job, i) =>
          job.origin === 'viewer'
            ? [
                {
                  target: downloadTargetToWire(job.target),
                  status: requestStatusToWire(false, rows[i]!.status),
                  mode: activeJobModeToWire(rows[i]),
                },
              ]
            : [],
        ),
      }
    })

    router.rpc(
      CinemaSourcesService.method.getRequestStatuses,
      async (req, call) => {
        const { viewer } = await requireCinemaAccess(call, ctx)
        const targets = req.targets.map(sourceTargetFromWire)
        const [library, jobs] = await Promise.all([
          inLibraryKeys(ctx.db, targets, viewer.userId),
          getLatestDownloadJobs(ctx.db, targets),
        ])
        // A job only queued for someone, never asked for by a viewer, looks untouched.
        const asked = await getJobIdsWithViewerRequests(
          ctx.db,
          jobs.map((job) => job.id),
        )
        const askedJobs = new Map(
          jobs
            .filter((job) => asked.has(job.id))
            .map((job) => [targetKey(downloadJobTarget(job)), job]),
        )
        return {
          titles: targets.map((target) => {
            const key = targetKey(target)
            const job = askedJobs.get(key)
            return {
              target: downloadTargetToWire(target),
              status: requestStatusToWire(library.has(key), job?.status),
              mode: activeJobModeToWire(job),
            }
          }),
        }
      },
    )

    router.rpc(
      CinemaSourcesService.method.listCatalogSeasons,
      async (req, call) => {
        await requireCinemaAccess(call, ctx)
        const tmdbSeriesId = parseInput(tmdbSeriesIdSchema, req.tmdbSeriesId)
        const tmdb = resolveTmdb(ctx)
        const series = await withCatalogErrors(() =>
          tmdb.getSeries(tmdbSeriesId),
        )
        if (!series) {
          throw new ConnectError('catalog series not found', Code.NotFound)
        }
        const summaries = catalogSeriesToWire(series).seasons ?? []
        const imageUrl = createCatalogImageUrlSigner(ctx)
        const seasons = await withCatalogErrors(() =>
          Promise.all(
            summaries.map((s) => tmdb.getSeason(tmdbSeriesId, s.seasonNumber!)),
          ),
        )
        return {
          seasons: summaries.map((summary, i) => {
            const season = seasons[i]
            return {
              summary,
              episodes: season
                ? (catalogSeasonToWire(season, imageUrl).episodes ?? [])
                : [],
            }
          }),
        }
      },
    )
  },
}
