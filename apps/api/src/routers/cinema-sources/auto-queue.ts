// Keeps a series going while someone watches it: playing an episode auto-queues the next ones
// for that viewer, so they count as the viewer's requests and fair share.
import { getActiveDownloadJob } from '#/data/cinema/download-job/get-download-job.js'
import { isPriorityAtLeast } from '#/data/cinema/download-job/modes.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import { getEpisodeTmdbIds } from '#/data/cinema/episode/get-episode.js'
import { getMyLatestRequestedJobs } from '#/data/cinema/request/get-request.js'
import { listEnabledSources } from '#/data/cinema/source/get-source.js'
import { getTitleAudio } from '#/data/cinema/title-audio/get-title-audio.js'
import type { ModuleContext } from '#/server/modules.js'
import { getCinemaLibraryStorage } from '#/services/quotas/index.js'

import { joinOrQueueJob } from './join-job.js'
import { planNextEpisodes } from './request-plan.js'

/**
 * Auto-queues the episodes after a library episode a viewer just started, as Download, the next
 * one medium and the rest low, or raises their active jobs to that. These are the aired ones,
 * then the next unaired one, which waits for its release. New jobs use the series' main audio
 * language. Returns the jobs queued or joined, in episode order. An episode is skipped when it
 * is in the library or the viewer is already on its job at that priority or higher. Nothing is
 * queued with no enabled source or a full library.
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
  const [planned, audio] = await Promise.all([
    planNextEpisodes(ctx, played, userId),
    getTitleAudio(ctx.db, { kind: 'series', tmdbId: played.tmdbSeriesId }),
  ])
  if (planned.length === 0) {
    return []
  }
  const jobs = planned.map((job) => ({
    ...job,
    audioLanguage: audio?.language ?? null,
  }))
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
  const due = jobs.filter((job, i) => {
    const current = active[i]
    return !(
      current &&
      mineIds.has(current.id) &&
      isPriorityAtLeast(current.priority, job.priority)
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
