import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CinemaSourcesService,
  type WatchRequestStatsResponseSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import { getDownloadJobCancellerNames } from '#/data/cinema/download-job-event/get-download-job-event.js'
import { getQueuedDownloadJobPlaces } from '#/data/cinema/download-job/get-download-job-place.js'
import {
  downloadJobTarget,
  getActiveDownloadJob,
  getActiveDownloadJobs,
} from '#/data/cinema/download-job/get-download-job.js'
import { isRelayMode } from '#/data/cinema/download-job/modes.js'
import { isWaitingForRelease } from '#/data/cinema/download-job/release.js'
import type {
  DownloadJobRow,
  DownloadTarget,
} from '#/data/cinema/download-job/types.js'
import { cancelDownloadJob } from '#/data/cinema/download-job/update-download-job-status.js'
import { lowerQueuedDownloadJob } from '#/data/cinema/download-job/update-download-job.js'
import { deleteMyRequest } from '#/data/cinema/request/delete-request.js'
import {
  getMyLatestRequestedJobs,
  getMyRequestById,
  getMyRequests,
  getRemainingRequests,
} from '#/data/cinema/request/get-request.js'
import { createSkippedEpisode } from '#/data/cinema/skipped-episode/create-skipped-episode.js'
import { deleteMySkippedEpisodes } from '#/data/cinema/skipped-episode/delete-skipped-episode.js'
import { audioTitleOf } from '#/data/cinema/title-audio/audio-title.js'
import { createTitleAudioIfNone } from '#/data/cinema/title-audio/create-title-audio.js'
import { getTitleAudio } from '#/data/cinema/title-audio/get-title-audio.js'
import type { Db, DbOrTx } from '#/db/index.js'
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
import {
  liveDownloadStats,
  watchLive,
} from '#/services/cinema-sources/index.js'
import { getCinemaLibraryStorage } from '#/services/quotas/index.js'
import { chooseCandidatesForJob } from '#/workers/cinema-sources-jobs/index.js'

import { withoutSkippedEpisodes } from './auto-queue.js'
import {
  MY_FINISHED_REQUESTS_MS,
  REQUEST_STATS_REFRESH_MS,
} from './constants.js'
import {
  libraryFullError,
  myRequestToWire,
  requestAudioFromWire,
  requestModeFromWire,
  requestTargetFromWire,
  statusTargetsFromWire,
  titleDownloadStatsToWire,
  titleRequestStatusToWire,
  unreleasedPlayNowError,
} from './convert.js'
import { joinOrQueueJob, lockActiveJob } from './join-job.js'
import { inLibraryKeys, planRequest, targetKey } from './request-plan.js'
import { loadTitleAudio, switchQueuedJobs } from './title-audio.js'

const tmdbSeriesIdSchema = positiveIntSchema('tmdb_series_id')
const requestIdSchema = requiredUuidSchema('request_id')

// Withdraws or dismisses one of the viewer's own requests, holding the job's lock throughout.
// A job left with no request is cancelled unless the relay is serving it; a queued
// job keeps going with the priority and mode of the requests left on it. Auto-queue never
// queues the episode for this viewer again, unless the job had already ended.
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
  const target = downloadJobTarget(job)
  if (target.kind === 'episode') {
    await createSkippedEpisode(tx, userId, target)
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

// Who cancelled each cancelled job among the given ones, by job ID.
function getCancellerNames(
  db: DbOrTx,
  jobs: DownloadJobRow[],
): Promise<Map<string, string>> {
  return getDownloadJobCancellerNames(
    db,
    jobs.filter((job) => job.status === 'cancelled').map((job) => job.id),
  )
}

type RequestStatsMessage = MessageInitShape<
  typeof WatchRequestStatsResponseSchema
>

interface RequestJobs {
  byTarget: Map<string, DownloadJobRow>
  places: Map<string, number>
}

// The viewer's newest requested job per title, as GetRequestStatuses reads it, plus the place
// in line of the queued ones.
async function loadRequestJobs(
  db: Db,
  userId: string,
  targets: DownloadTarget[],
): Promise<RequestJobs> {
  // One snapshot, so a claim between the reads cannot leave a queued job without a place.
  const { jobs, places } = await db.transaction(
    async (tx) => {
      const jobs = await getMyLatestRequestedJobs(tx, userId, targets)
      const places = await getQueuedDownloadJobPlaces(
        tx,
        jobs.filter((job) => job.status === 'queued').map((job) => job.id),
      )
      return { jobs, places }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
  return {
    byTarget: new Map(
      jobs.map((job) => [targetKey(downloadJobTarget(job)), job]),
    ),
    places,
  }
}

// Speed history and timestamps carry bigints, which JSON cannot write as is.
function messageKey(message: RequestStatsMessage): string {
  return JSON.stringify(message, (_key, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value,
  )
}

/**
 * The viewer's live stats for the given titles. Job rows and places in line come from Postgres,
 * reread in the background every few seconds; speed comes from the in-memory store each push.
 * The version moves only when this viewer's message changes, so other viewers' downloads do
 * not cut the heartbeat short.
 */
async function* watchRequestStats(
  db: Db,
  userId: string,
  targets: DownloadTarget[],
  signal: AbortSignal,
): AsyncGenerator<RequestStatsMessage> {
  let loadStartedAt = Date.now()
  let jobs = await loadRequestJobs(db, userId, targets)
  let loading = false

  function reloadWhenStale(): void {
    if (loading || Date.now() - loadStartedAt < REQUEST_STATS_REFRESH_MS) {
      return
    }
    loading = true
    loadStartedAt = Date.now()
    loadRequestJobs(db, userId, targets)
      .then(
        (next) => {
          jobs = next
        },
        (err: unknown) =>
          log().error({ err }, 'cinema request stats refresh failed'),
      )
      .finally(() => {
        loading = false
      })
  }

  function message(): RequestStatsMessage {
    const live = new Map(
      liveDownloadStats.jobs().map((entry) => [entry.jobId, entry]),
    )
    return {
      titles: targets.map((target) => {
        const job = jobs.byTarget.get(targetKey(target))
        return titleDownloadStatsToWire(
          target,
          job,
          job ? (live.get(job.id) ?? null) : null,
          job ? (jobs.places.get(job.id) ?? null) : null,
        )
      }),
    }
  }

  let current = message()
  let key = messageKey(current)
  let version = 0
  yield* watchLive(
    signal,
    () => {
      reloadWhenStale()
      const next = message()
      const nextKey = messageKey(next)
      if (nextKey !== key) {
        current = next
        key = nextKey
        version++
      }
      return version
    },
    () => current,
  )
}

export const module: ApiModule = {
  name: 'cinema-sources-requests',
  rpc(router, ctx) {
    router.rpc(CinemaSourcesService.method.requestTitle, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const target = requestTargetFromWire(req.target)
      const mode = requestModeFromWire(req.mode)
      const audioLanguage = requestAudioFromWire(req.audioLanguage)
      const jobs = await withoutSkippedEpisodes(
        ctx.db,
        viewer.userId,
        await planRequest(ctx, target, viewer.userId, mode),
      )
      // Soft cap: a full library refuses the whole request, including any auto-queued next
      // episode. Jobs already queued still run, and the eviction worker frees space.
      const storage = await getCinemaLibraryStorage(ctx)
      if (storage.capBytes !== null && storage.usedBytes >= storage.capBytes) {
        throw libraryFullError()
      }

      const title = audioTitleOf(target)
      // Jobs are taken in title order, so concurrent requests lock rows in the same order.
      const rows = await ctx.db.transaction(async (tx) => {
        // The first language chosen for a title is a change from its original one, so the
        // title's queued jobs switch to it.
        if (
          audioLanguage &&
          (await createTitleAudioIfNone(tx, title, audioLanguage))
        ) {
          await switchQueuedJobs(tx, title, audioLanguage, viewer.userId)
        }
        // The title's language covers every job the request queues, including a next episode. A
        // running job keeps the language it started with.
        const audio = await getTitleAudio(tx, title)
        const joined: DownloadJobRow[] = []
        for (const job of jobs) {
          // A job still waiting for its release keeps waiting, even when TMDB now says it is out.
          if (isRelayMode(job.mode)) {
            const active = await getActiveDownloadJob(tx, job.target)
            if (active && isWaitingForRelease(active, new Date())) {
              throw unreleasedPlayNowError()
            }
          }
          joined.push(
            await joinOrQueueJob(tx, viewer.userId, {
              ...job,
              audioLanguage: audio?.language ?? null,
            }),
          )
        }
        // Asking for an episode again takes back the viewer's own cancel of it.
        await deleteMySkippedEpisodes(
          tx,
          viewer.userId,
          jobs
            .filter((job) => !job.autoQueued)
            .map((job) => job.target)
            .filter((t) => t.kind === 'episode'),
        )
        return joined
      })
      // A Play now job gets its candidates now rather than on the worker's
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
      const audio = await loadTitleAudio(
        ctx,
        jobs.map((job) => job.target),
      )
      return {
        titles: jobs.map((job, i) =>
          titleRequestStatusToWire(
            job.target,
            false,
            rows[i],
            audio.get(targetKey(job.target)),
          ),
        ),
      }
    })

    router.rpc(
      CinemaSourcesService.method.getRequestStatuses,
      async (req, call) => {
        const { viewer } = await requireCinemaAccess(call, ctx)
        const targets = statusTargetsFromWire(req.targets)
        // Only the caller's own requests count, except that the caller learns when someone else
        // waits for a title's release.
        const [library, jobs, active, audio] = await Promise.all([
          inLibraryKeys(ctx.db, targets, viewer.userId),
          getMyLatestRequestedJobs(ctx.db, viewer.userId, targets),
          getActiveDownloadJobs(ctx.db, targets),
          loadTitleAudio(ctx, targets),
        ])
        const byTarget = new Map(
          jobs.map((job) => [targetKey(downloadJobTarget(job)), job]),
        )
        const activeByTarget = new Map(
          active.map((job) => [targetKey(downloadJobTarget(job)), job]),
        )
        const cancelledBy = await getCancellerNames(ctx.db, jobs)
        const now = new Date()
        return {
          titles: targets.map((target) => {
            const key = targetKey(target)
            const job = byTarget.get(key)
            const other = activeByTarget.get(key)
            return titleRequestStatusToWire(
              target,
              library.has(key),
              job,
              audio.get(key),
              job && cancelledBy.get(job.id),
              other !== undefined &&
                other.id !== job?.id &&
                isWaitingForRelease(other, now),
            )
          }),
        }
      },
    )

    router.rpc(
      CinemaSourcesService.method.watchRequestStats,
      async function* (req, call) {
        const { viewer } = await requireCinemaAccess(call, ctx)
        const targets = statusTargetsFromWire(req.targets)
        yield* watchRequestStats(ctx.db, viewer.userId, targets, call.signal)
      },
    )

    router.rpc(
      CinemaSourcesService.method.listMyRequests,
      async (_req, call) => {
        const { viewer } = await requireCinemaAccess(call, ctx)
        const since = new Date(Date.now() - MY_FINISHED_REQUESTS_MS)
        const items = await getMyRequests(ctx.db, viewer.userId, since)
        const cancelledBy = await getCancellerNames(
          ctx.db,
          items.map((item) => item.job),
        )
        const imageUrl = createCatalogImageUrlSigner(ctx)
        return {
          requests: items.map((item) =>
            myRequestToWire(item, imageUrl, cancelledBy.get(item.job.id)),
          ),
        }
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
