// Keeps a series going while someone watches it: playing an episode queues the next aired one
// for that viewer, as if they had asked for it, so it counts as their request and fair share.
import { getActiveDownloadJob } from '#/data/cinema/download-job/get-download-job.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import { getEpisodeTmdbIds } from '#/data/cinema/episode/get-episode.js'
import {
  getMyLatestRequestedJobs,
  getMyLatestSeriesJob,
} from '#/data/cinema/request/get-request.js'
import { listEnabledSources } from '#/data/cinema/source/get-source.js'
import type { ModuleContext } from '#/server/modules.js'
import { getCinemaLibraryStorage } from '#/services/quotas/index.js'

import { joinOrQueueJob } from './join-job.js'
import { planNextEpisode } from './request-plan.js'

/**
 * Queues the episode after a library episode a viewer just started, medium and When ready, or
 * raises its active job to medium. A new job takes the audio choice of the viewer's newest job on
 * the series. Returns the job, or null when nothing was done: no enabled
 * source, a full library, no next aired episode, the next one already in the
 * library, or the viewer already on its job at medium or higher.
 */
export async function queueNextEpisode(
  ctx: ModuleContext,
  userId: string,
  episodeId: string,
): Promise<DownloadJobRow | null> {
  const [sources, played, storage] = await Promise.all([
    listEnabledSources(ctx.db),
    getEpisodeTmdbIds(ctx.db, episodeId),
    getCinemaLibraryStorage(ctx),
  ])
  if (sources.length === 0 || !played) {
    return null
  }
  if (storage.capBytes !== null && storage.usedBytes >= storage.capBytes) {
    return null
  }
  const [planned, latest] = await Promise.all([
    planNextEpisode(ctx, played, userId),
    getMyLatestSeriesJob(ctx.db, userId, played.tmdbSeriesId),
  ])
  if (!planned) {
    return null
  }
  // The viewer keeps watching in the audio language they last asked for on this series, even
  // when that job fell back to English.
  const job = latest
    ? {
        ...planned,
        audioLanguage: latest.requestedAudioLanguage,
        whenAudioMissing: latest.whenAudioMissing,
      }
    : planned
  // Replaying an episode must not log another join on a job the viewer already asked for.
  const [active, [mine]] = await Promise.all([
    getActiveDownloadJob(ctx.db, job.target),
    getMyLatestRequestedJobs(ctx.db, userId, [job.target]),
  ])
  if (active && active.priority !== 'low' && mine?.id === active.id) {
    return null
  }
  return ctx.db.transaction((tx) => joinOrQueueJob(tx, userId, job))
}
