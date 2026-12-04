import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import { getDownloadJobByIdForUpdate } from '#/data/cinema/download-job/get-download-job-by-id.js'
import {
  downloadJobTarget,
  getActiveDownloadJob,
} from '#/data/cinema/download-job/get-download-job.js'
import { isRelayMode } from '#/data/cinema/download-job/modes.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import { cancelDownloadJob } from '#/data/cinema/download-job/update-download-job-status.js'
import {
  lowerQueuedDownloadJob,
  raiseDownloadJobPriority,
  raiseDownloadJobToRelayMode,
} from '#/data/cinema/download-job/update-download-job.js'
import { createOrRaiseRequest } from '#/data/cinema/request/create-request.js'
import { deleteMyRequest } from '#/data/cinema/request/delete-request.js'
import {
  getMyLatestRequestedJobs,
  getMyRequestById,
  getMyRequests,
  getRemainingRequests,
} from '#/data/cinema/request/get-request.js'
import type { DbOrTx } from '#/db/index.js'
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
  requestModeToWire,
  requestPriorityToWire,
  requestTargetFromWire,
  sourceTargetFromWire,
  titleRequestStatusToWire,
} from './convert.js'
import {
  inLibraryKeys,
  planRequest,
  targetKey,
  type PlannedRequest,
} from './request-plan.js'

const tmdbSeriesIdSchema = positiveIntSchema('tmdb_series_id')
const requestIdSchema = requiredUuidSchema('request_id')

// Locks an active job the way CancelMyRequest does, so a join and a cancel never interleave.
// Null when the job finished or was cancelled since it was read.
async function lockActiveJob(
  tx: DbOrTx,
  jobId: string,
): Promise<DownloadJobRow | null> {
  const row = await getDownloadJobByIdForUpdate(tx, jobId)
  return row?.status === 'queued' || row?.status === 'downloading' ? row : null
}

// Withdraws or dismisses one of the viewer's own requests, holding the job's lock throughout.
// A job left with no request of any origin is cancelled unless the relay is serving it; a queued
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
    const found = created ? null : await getActiveDownloadJob(tx, job.target)
    const row = created ?? (found && (await lockActiveJob(tx, found.id)))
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
            ? [titleRequestStatusToWire(job.target, false, rows[i])]
            : [],
        ),
      }
    })

    router.rpc(
      CinemaSourcesService.method.getRequestStatuses,
      async (req, call) => {
        const { viewer } = await requireCinemaAccess(call, ctx)
        const targets = req.targets.map(sourceTargetFromWire)
        // Only the caller's own requests count; others' and automatic ones look untouched.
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
