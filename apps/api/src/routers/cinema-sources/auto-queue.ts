// Keeps a series going while someone watches it: playing an episode auto-queues the next aired
// ones for that viewer, so they count as the viewer's requests and fair share.
import { getActiveDownloadJob } from '#/data/cinema/download-job/get-download-job.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import { getEpisodeTmdbIds } from '#/data/cinema/episode/get-episode.js'
import {
  getMyLatestRequestedJobs,
  getMyLatestSeriesJob,
} from '#/data/cinema/request/get-request.js'
import { listEnabledSources } from '#/data/cinema/source/get-source.js'
import { cinemaRequestPriority } from '#/db/schemas/cinema/requests.js'
import type { ModuleContext } from '#/server/modules.js'
import { getCinemaLibraryStorage } from '#/services/quotas/index.js'

import { joinOrQueueJob } from './join-job.js'
import { planNextEpisodes } from './request-plan.js'

/**
 * Auto-queues the aired episodes after a library episode a viewer just started, When ready, the
 * next one medium and the rest low, or raises their active jobs to that. New jobs take the audio
 * choice of the viewer's newest job on the series. Returns the jobs queued or joined, in episode
 * order. An episode is skipped when it is in the library or the viewer is already on its job at
 * that priority or higher. Nothing is queued with no enabled source or a full library.
 */
export async function queueNextEpisodes(
  ctx: ModuleContext,
  userId: string,
  episodeId: string,
): Promise<DownloadJobRow[]> {
  const [sources, played, storage] = await Promise.all([
    listEnabledSources(ctx.db),
    getEpisodeTmdbIds(ctx.db, episodeId),
    getCinemaLibraryStorage(ctx),
  ])
  if (sources.length === 0 || !played) {
    return []
  }
  if (storage.capBytes !== null && storage.usedBytes >= storage.capBytes) {
    return []
  }
  const [planned, latest] = await Promise.all([
    planNextEpisodes(ctx, played, userId),
    getMyLatestSeriesJob(ctx.db, userId, played.tmdbSeriesId),
  ])
  if (planned.length === 0) {
    return []
  }
  // The viewer keeps watching in the audio language they last asked for on this series, even
  // when that job fell back to English.
  const jobs = latest
    ? planned.map((job) => ({
        ...job,
        audioLanguage: latest.requestedAudioLanguage,
        whenAudioMissing: latest.whenAudioMissing,
      }))
    : planned
  // Replaying an episode must not log another join on a job the viewer already asked for.
  const [active, mine] = await Promise.all([
    Promise.all(jobs.map((job) => getActiveDownloadJob(ctx.db, job.target))),
    getMyLatestRequestedJobs(
      ctx.db,
      userId,
      jobs.map((job) => job.target),
    ),
  ])
  const mineIds = new Set(mine.map((job) => job.id))
  // Postgres declares priorities high first, so the enum order is the ranking.
  const rank = cinemaRequestPriority.enumValues
  const due = jobs.filter((job, i) => {
    const current = active[i]
    return !(
      current &&
      mineIds.has(current.id) &&
      rank.indexOf(current.priority) <= rank.indexOf(job.priority)
    )
  })
  if (due.length === 0) {
    return []
  }
  return ctx.db.transaction(async (tx) => {
    const joined: DownloadJobRow[] = []
    for (const job of due) {
      joined.push(await joinOrQueueJob(tx, userId, job))
    }
    return joined
  })
}
