// Queues titles for a viewer without them asking: playing an episode auto-queues the next ones,
// and saving a title to My List queues it. They count as the viewer's requests and fair share.
import { getActiveDownloadJob } from '#/data/cinema/download-job/get-download-job.js'
import { isPriorityAtLeast } from '#/data/cinema/download-job/modes.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import { getEpisodeTmdbIds } from '#/data/cinema/episode/get-episode.js'
import type { MyListTitle } from '#/data/cinema/my-list/types.js'
import { getMyLatestRequestedJobs } from '#/data/cinema/request/get-request.js'
import { getSkippedEpisodes } from '#/data/cinema/skipped-episode/get-skipped-episode.js'
import { listEnabledSources } from '#/data/cinema/source/get-source.js'
import { getTitleAudio } from '#/data/cinema/title-audio/get-title-audio.js'
import type { AudioTitle } from '#/data/cinema/title-audio/types.js'
import { getLastWatchedEpisode } from '#/data/cinema/watch-progress/get-last-watched-episode.js'
import type { DbOrTx } from '#/db/index.js'
import type { ModuleContext } from '#/server/modules.js'
import { getCinemaLibraryStorage } from '#/services/quotas/index.js'

import { planNextEpisodes, planSavedTitle } from './auto-queue-plan.js'
import { joinOrQueueJob } from './join-job.js'
import { targetKey, type PlannedJob } from './request-plan.js'

// True when auto-queue may add work: a source is enabled and the library is under its cap.
async function canAutoQueue(ctx: ModuleContext): Promise<boolean> {
  const [sources, storage] = await Promise.all([
    listEnabledSources(ctx.db),
    getCinemaLibraryStorage(ctx),
  ])
  return (
    sources.length > 0 &&
    (storage.capBytes === null || storage.usedBytes < storage.capBytes)
  )
}

/**
 * The planned jobs without the auto-queued episodes the viewer cancelled before, or a
 * Super-Admin cancelled for everyone. Jobs the viewer asked for themselves stay.
 */
export async function withoutSkippedEpisodes(
  db: DbOrTx,
  userId: string,
  planned: PlannedJob[],
): Promise<PlannedJob[]> {
  const episodes = planned
    .filter((job) => job.autoQueued)
    .map((job) => job.target)
    .filter((target) => target.kind === 'episode')
  const skipped = await getSkippedEpisodes(db, userId, episodes)
  const keys = new Set(skipped.map(targetKey))
  return planned.filter(
    (job) => !job.autoQueued || !keys.has(targetKey(job.target)),
  )
}

// Joins or queues the planned jobs for the viewer in the title's main audio language, leaving
// out skipped episodes and any job the viewer is already on at that priority or higher. With
// firstIsMedium, the first job left after the skips goes medium.
async function queueAutoJobs(
  ctx: ModuleContext,
  userId: string,
  title: AudioTitle,
  planned: PlannedJob[],
  { firstIsMedium = false } = {},
): Promise<DownloadJobRow[]> {
  if (planned.length === 0) {
    return []
  }
  const [unskipped, active, mine] = await Promise.all([
    withoutSkippedEpisodes(ctx.db, userId, planned),
    Promise.all(planned.map((job) => getActiveDownloadJob(ctx.db, job.target))),
    getMyLatestRequestedJobs(
      ctx.db,
      userId,
      planned.map((job) => job.target),
    ),
  ])
  const allowed = new Set(unskipped)
  const mineIds = new Set(mine.map((job) => job.id))
  // A skipped episode the viewer is on is one they asked for themselves, so it still counts.
  const wanted = planned
    .map((job, i) => {
      const current = active[i]
      return {
        job,
        joined: current && mineIds.has(current.id) ? current : null,
      }
    })
    .filter(({ job, joined }) => joined || allowed.has(job))
  // Replaying an episode must not log another join on a job the viewer already asked for.
  const due = wanted
    .map(({ job, joined }, i) => ({
      job:
        firstIsMedium && i === 0
          ? { ...job, priority: 'medium' as const }
          : job,
      joined,
    }))
    .filter(
      ({ job, joined }) =>
        !joined || !isPriorityAtLeast(joined.priority, job.priority),
    )
  if (due.length === 0) {
    return []
  }
  const audio = await getTitleAudio(ctx.db, title)
  return ctx.db.transaction(async (tx) => {
    const rows: DownloadJobRow[] = []
    for (const { job } of due) {
      rows.push(
        await joinOrQueueJob(tx, userId, {
          ...job,
          audioLanguage: audio?.language ?? null,
        }),
      )
    }
    return rows
  })
}

/**
 * Auto-queues the episodes after a library episode a viewer just started, as Download, the next
 * one medium and the rest low, or raises their active jobs to that. These are the aired ones,
 * then the next unaired one, which waits for its release. New jobs use the series' main audio
 * language. Returns the jobs queued or joined, in episode order. An episode is skipped when it
 * is in the library, was cancelled by the viewer or a Super-Admin, or the viewer is already on
 * its job at that priority or higher. Nothing is queued with no enabled source or a full
 * library.
 */
export async function queueNextEpisodes(
  ctx: ModuleContext,
  userId: string,
  episodeId: string,
): Promise<DownloadJobRow[]> {
  const [allowed, played] = await Promise.all([
    canAutoQueue(ctx),
    getEpisodeTmdbIds(ctx.db, episodeId),
  ])
  if (!allowed || !played) {
    return []
  }
  const planned = await planNextEpisodes(ctx, played, userId)
  // The first one still missing is the next the viewer needs.
  return queueAutoJobs(
    ctx,
    userId,
    { kind: 'series', tmdbId: played.tmdbSeriesId },
    planned,
    { firstIsMedium: true },
  )
}

/**
 * Auto-queues a title a viewer just saved to My List, low and as Download: a released movie
 * with no playable file, or a series' first aired episodes, those after the last one the viewer
 * watched and the first of the season now airing, without the episodes already in the library.
 * Returns the jobs queued or joined, in title order. Nothing is queued with no enabled source
 * or a full library, and a cancelled episode or a job the viewer is already on is skipped.
 */
export async function queueSavedTitle(
  ctx: ModuleContext,
  userId: string,
  title: MyListTitle,
): Promise<DownloadJobRow[]> {
  const [allowed, lastWatched] = await Promise.all([
    canAutoQueue(ctx),
    title.kind === 'series'
      ? getLastWatchedEpisode(ctx.db, userId, title.tmdbId)
      : null,
  ])
  if (!allowed) {
    return []
  }
  const planned = await planSavedTitle(ctx, title, userId, lastWatched)
  return queueAutoJobs(ctx, userId, title, planned)
}
