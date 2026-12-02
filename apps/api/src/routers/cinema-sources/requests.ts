import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import {
  downloadJobTarget,
  getActiveDownloadJob,
  getLatestDownloadJobs,
} from '#/data/cinema/download-job/get-download-job.js'
import type {
  DownloadJobRow,
  NewDownloadJob,
} from '#/data/cinema/download-job/types.js'
import { raiseDownloadJobPriority } from '#/data/cinema/download-job/update-download-job.js'
import { createOrRaiseRequest } from '#/data/cinema/request/create-request.js'
import type { DbOrTx } from '#/db/index.js'
import { parseInput, positiveIntSchema } from '#/lib/validation.js'
import {
  catalogSeasonToWire,
  catalogSeriesToWire,
  requireCinemaAccess,
  withCatalogErrors,
} from '#/routers/cinema/convert.js'
import type { ApiModule } from '#/server/modules.js'

import {
  downloadTargetToWire,
  requestStatusToWire,
  requestTargetFromWire,
  sourceTargetFromWire,
} from './convert.js'
import {
  inLibraryKeys,
  planRequest,
  resolveTmdb,
  targetKey,
} from './request-plan.js'

const tmdbSeriesIdSchema = positiveIntSchema('tmdb_series_id')

// Joins the title's active job or queues one, then records the viewer's request. When the
// active job finishes between the insert and the read, the second pass queues a new one.
async function joinOrQueueJob(
  tx: DbOrTx,
  userId: string,
  job: NewDownloadJob,
): Promise<DownloadJobRow> {
  for (let pass = 0; pass < 2; pass++) {
    const row =
      (await createDownloadJobIfNoneActive(tx, job)) ??
      (await getActiveDownloadJob(tx, job.target))
    if (row) {
      await raiseDownloadJobPriority(tx, row.id, job.priority)
      await createOrRaiseRequest(tx, {
        userId,
        jobId: row.id,
        priority: job.priority,
      })
      return row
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
      const jobs = await planRequest(ctx, target, viewer.userId)

      // Jobs are taken in title order, so concurrent requests lock rows in the same order.
      const rows = await ctx.db.transaction(async (tx) => {
        const joined: DownloadJobRow[] = []
        for (const job of jobs) {
          joined.push(await joinOrQueueJob(tx, viewer.userId, job))
        }
        return joined
      })
      return {
        titles: jobs.map((job, i) => ({
          target: downloadTargetToWire(job.target),
          status: requestStatusToWire(false, rows[i]!.status),
        })),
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
        const jobStatus = new Map(
          jobs.map((job) => [targetKey(downloadJobTarget(job)), job.status]),
        )
        return {
          titles: targets.map((target) => {
            const key = targetKey(target)
            return {
              target: downloadTargetToWire(target),
              status: requestStatusToWire(library.has(key), jobStatus.get(key)),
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
                ? (catalogSeasonToWire(season).episodes ?? [])
                : [],
            }
          }),
        }
      },
    )
  },
}
