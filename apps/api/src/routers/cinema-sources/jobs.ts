import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import { getDownloadJobEvents } from '#/data/cinema/download-job-event/get-download-job-event.js'
import { getDownloadJobById } from '#/data/cinema/download-job/get-download-job-by-id.js'
import { getDownloadJobPage } from '#/data/cinema/download-job/get-download-job-page.js'
import { getQueuedDownloadJobsInOrder } from '#/data/cinema/download-job/get-download-job-place.js'
import { cancelDownloadJob } from '#/data/cinema/download-job/update-download-job-status.js'
import { requireSuperAdmin } from '#/guards.js'
import { paged, pageSize } from '#/lib/paging.js'
import { parseInput, requiredUuidSchema, uuidSchema } from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'
import {
  getBusyTorrents,
  liveDownloadStats,
  startLiveStreams,
  stopLiveStreams,
  waitsForTorrent,
  watchLive,
} from '#/services/cinema-sources/index.js'

import {
  downloadJobEventToWire,
  downloadJobToWire,
  downloadStatsToWire,
  jobStatusesFromWire,
} from './convert.js'

const jobIdSchema = requiredUuidSchema('job_id')

export const module: ApiModule = {
  name: 'cinema-sources-job-admin',
  rpc(router, ctx) {
    router.rpc(
      CinemaSourcesService.method.watchDownloadStats,
      async function* (_req, call) {
        await requireSuperAdmin(call, ctx)
        yield* watchLive(
          call.signal,
          () => liveDownloadStats.version(),
          () =>
            downloadStatsToWire(
              liveDownloadStats.jobs(),
              liveDownloadStats.downloader(),
            ),
        )
      },
    )

    router.rpc(
      CinemaSourcesService.method.listDownloadJobs,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const statuses = jobStatusesFromWire(req.statuses)
        const query = req.query.trim() || undefined
        const { rows, nextPageToken } = await paged(
          req,
          (after, limit) => {
            if (after) {
              parseInput(uuidSchema, after.id, 'page_token is not valid')
            }
            return getDownloadJobPage(ctx.db, { after, limit, statuses, query })
          },
          (row) => ({ createdAt: row.createdAt, id: row.id }),
        )
        return { jobs: rows.map(downloadJobToWire), nextPageToken }
      },
    )

    router.rpc(
      CinemaSourcesService.method.listQueuedDownloadJobs,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const size = pageSize(req.pageSize)
        // One extra row tells whether more jobs wait behind the page.
        const rows = await getQueuedDownloadJobsInOrder(ctx.db, size + 1)
        const busyTorrents = await getBusyTorrents(ctx.db)
        return {
          jobs: rows.slice(0, size).map((row) => ({
            ...downloadJobToWire(row),
            waitingForTorrent: waitsForTorrent(row, busyTorrents),
          })),
          more: rows.length > size,
        }
      },
    )

    router.rpc(
      CinemaSourcesService.method.cancelDownloadJob,
      async (req, call) => {
        const admin = await requireSuperAdmin(call, ctx)
        const jobId = parseInput(jobIdSchema, req.jobId)
        const cancelled = await ctx.db.transaction(async (tx) => {
          const row = await cancelDownloadJob(tx, jobId)
          if (row) {
            await createDownloadJobEvents(tx, [
              {
                jobId: row.id,
                kind: 'cancelled',
                details: { bySuperAdmin: true },
                userId: admin.userId,
              },
            ])
          }
          return row
        })
        if (cancelled) {
          return { job: downloadJobToWire(cancelled) }
        }
        const job = await getDownloadJobById(ctx.db, jobId)
        if (!job) {
          throw new ConnectError('no such download job', Code.NotFound)
        }
        if (job.status !== 'cancelled') {
          throw new ConnectError(
            `download job is already ${job.status}`,
            Code.FailedPrecondition,
          )
        }
        return { job: downloadJobToWire(job) }
      },
    )

    router.rpc(
      CinemaSourcesService.method.getDownloadJobEvents,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const jobId = parseInput(jobIdSchema, req.jobId)
        const [job, events] = await Promise.all([
          getDownloadJobById(ctx.db, jobId),
          getDownloadJobEvents(ctx.db, jobId),
        ])
        if (!job) {
          throw new ConnectError('no such download job', Code.NotFound)
        }
        return { events: events.map(downloadJobEventToWire) }
      },
    )
  },
  start() {
    startLiveStreams()
  },
  // Open streams end at once, so shutdown never waits out their 5 minutes.
  stop() {
    stopLiveStreams()
  },
}
