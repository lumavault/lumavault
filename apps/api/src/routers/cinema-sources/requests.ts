import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import { downloadJobTarget } from '#/data/cinema/download-job/get-download-job.js'
import { isRelayMode } from '#/data/cinema/download-job/modes.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import { cancelDownloadJob } from '#/data/cinema/download-job/update-download-job-status.js'
import { lowerQueuedDownloadJob } from '#/data/cinema/download-job/update-download-job.js'
import { deleteMyRequest } from '#/data/cinema/request/delete-request.js'
import {
  getMyLatestRequestedJobs,
  getMyRequestById,
  getMyRequests,
  getRemainingRequests,
} from '#/data/cinema/request/get-request.js'
import type { DbOrTx } from '#/db/index.js'
import { log } from '#/lib/logger.js'
import {
  parseInput,
  positiveIntSchema,
  requiredUuidSchema,
} from '#/lib/validation.js'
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

import { MY_FINISHED_REQUESTS_MS } from './constants.js'
import {
  libraryFullError,
  myRequestToWire,
  requestModeFromWire,
  requestTargetFromWire,
  sourceTargetFromWire,
  titleRequestStatusToWire,
} from './convert.js'
import { joinOrQueueJob, lockActiveJob } from './join-job.js'
import { inLibraryKeys, planRequest, targetKey } from './request-plan.js'

const tmdbSeriesIdSchema = positiveIntSchema('tmdb_series_id')
const requestIdSchema = requiredUuidSchema('request_id')

// Withdraws or dismisses one of the viewer's own requests, holding the job's lock throughout.
// A job left with no request is cancelled unless the relay is serving it; a queued
// job keeps going with the priority and mode of the requests left on it.
async function cancelMyRequest(
  tx: DbOrTx,
  userId: string,
  requestId: string,
): Promise<void> {
  const request = await getMyRequestById(tx, userId, requestId)
  if (!request) {
    return
  }
  const job = await lockActiveJob(tx, request.jobId)
  const deleted = await deleteMyRequest(tx, userId, request.id)
  if (!deleted || !job) {
    return
  }
  const remaining = await getRemainingRequests(tx, job.id)
  if (remaining.priority === null) {
    if (job.servingStartedAt) {
      return
    }
    const cancelled = await cancelDownloadJob(tx, job.id)
    if (cancelled) {
      await createDownloadJobEvents(tx, [
        {
          jobId: job.id,
          kind: 'cancelled',
          details: { bySuperAdmin: false },
          userId,
        },
      ])
    }
    return
  }
  if (job.status === 'queued') {
    await lowerQueuedDownloadJob(tx, job.id, {
      priority: remaining.priority,
      whenReady: isRelayMode(job.mode) && !remaining.hasRelayMode,
    })
  }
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
            log().error(
              { err, job_id: row.id },
              'cinema relay candidate choice failed',
            ),
          )
        }
      }
      return {
        titles: jobs.map((job, i) =>
          titleRequestStatusToWire(job.target, false, rows[i]),
        ),
      }
    })

    router.rpc(
      CinemaSourcesService.method.getRequestStatuses,
      async (req, call) => {
        const { viewer } = await requireCinemaAccess(call, ctx)
        const targets = req.targets.map(sourceTargetFromWire)
        // Only the caller's own requests count; others' look untouched.
        const [library, jobs] = await Promise.all([
          inLibraryKeys(ctx.db, targets, viewer.userId),
          getMyLatestRequestedJobs(ctx.db, viewer.userId, targets),
        ])
        const byTarget = new Map(
          jobs.map((job) => [targetKey(downloadJobTarget(job)), job]),
        )
        return {
          titles: targets.map((target) => {
            const key = targetKey(target)
            return titleRequestStatusToWire(
              target,
              library.has(key),
              byTarget.get(key),
            )
          }),
        }
      },
    )

    router.rpc(
      CinemaSourcesService.method.listMyRequests,
      async (_req, call) => {
        const { viewer } = await requireCinemaAccess(call, ctx)
        const since = new Date(Date.now() - MY_FINISHED_REQUESTS_MS)
        const items = await getMyRequests(ctx.db, viewer.userId, since)
        const imageUrl = createCatalogImageUrlSigner(ctx)
        return { requests: items.map((item) => myRequestToWire(item, imageUrl)) }
      },
    )

    router.rpc(
      CinemaSourcesService.method.cancelMyRequest,
      async (req, call) => {
        const { viewer } = await requireCinemaAccess(call, ctx)
        const requestId = parseInput(requestIdSchema, req.requestId)
        await ctx.db.transaction((tx) =>
          cancelMyRequest(tx, viewer.userId, requestId),
        )
        return {}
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
