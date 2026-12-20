import type { DownloadTarget } from '#/data/cinema/download-job/types.js'
import { listEnabledSources } from '#/data/cinema/source/get-source.js'
import { getDueTitles } from '#/data/cinema/title-availability/get-title-availability.js'
import type {
  AvailabilityAnswer,
  AvailabilityTitle,
} from '#/data/cinema/title-availability/types.js'
import { updateTitleAvailability } from '#/data/cinema/title-availability/update-title-availability.js'
import { getRecentlyWatchedTitles } from '#/data/cinema/watch-progress/get-recently-watched.js'
import type { ModuleContext } from '#/server/modules.js'
import {
  fetchSourceStreams,
  tmdbClientFor,
} from '#/services/cinema-sources/index.js'

import {
  RECHECK_NO_MS,
  RECHECK_YES_MS,
  RETRY_UNKNOWN_MS,
  SEED_TITLE_LIMIT,
  TITLE_AVAILABILITY_BATCH_SIZE,
  WATCHED_POSITION_MS,
} from './constants.js'

export interface TitleAvailabilitySummary {
  /** True when no source was enabled, so nothing was checked. */
  noSources: boolean
  yes: number
  no: number
  /** Checks where no source offered a stream but a source or TMDB failed. */
  unknown: number
}

export interface TitleAvailabilityOptions {
  batchSize?: number
  now?: () => Date
  shouldStop?: () => boolean
  onError?: (err: unknown) => void
}

const RECHECK_MS: Record<AvailabilityAnswer, number> = {
  yes: RECHECK_YES_MS,
  no: RECHECK_NO_MS,
  unknown: RETRY_UNKNOWN_MS,
}

/**
 * Checks one batch of due titles against every enabled source and stores each answer as it
 * comes, so a stopped run keeps what it found. Titles go one after another.
 */
export async function checkTitleAvailability(
  ctx: ModuleContext,
  options: TitleAvailabilityOptions = {},
): Promise<TitleAvailabilitySummary> {
  const now = options.now ?? (() => new Date())
  const summary: TitleAvailabilitySummary = {
    noSources: false,
    yes: 0,
    no: 0,
    unknown: 0,
  }
  // Without a source every answer would be a no; enabling one makes those due anyway.
  if ((await listEnabledSources(ctx.db)).length === 0) {
    summary.noSources = true
    return summary
  }
  const seeds = await getRecentlyWatchedTitles(ctx.db, {
    watchedPositionMs: WATCHED_POSITION_MS,
    limit: SEED_TITLE_LIMIT,
  })
  const pickedAt = now()
  const titles = await getDueTitles(ctx.db, {
    now: pickedAt,
    seeds,
    limit: options.batchSize ?? TITLE_AVAILABILITY_BATCH_SIZE,
  })
  for (const title of titles) {
    if (options.shouldStop?.()) {
      break
    }
    let answer: AvailabilityAnswer
    try {
      answer = await checkTitle(ctx, title)
    } catch (err) {
      // TMDB or the database failed; retry soon and keep the last answer.
      options.onError?.(err)
      answer = 'unknown'
    }
    const at = now()
    await updateTitleAvailability(
      ctx.db,
      [{ title, answer, dueAt: new Date(at.getTime() + RECHECK_MS[answer]) }],
      at,
      // A source change during the check made the title due again; that wins.
      { dueBy: pickedAt },
    )
    summary[answer] += 1
  }
  return summary
}

// Yes when any source offers any stream, before ranking, as the title page's check does.
async function checkTitle(
  ctx: ModuleContext,
  title: AvailabilityTitle,
): Promise<AvailabilityAnswer> {
  const target = await targetFor(ctx, title)
  if (!target) {
    return 'no'
  }
  const results = await fetchSourceStreams(ctx, target, {
    recordHealth: false,
  })
  if (!results) {
    return 'no'
  }
  if (results.some((r) => r.candidates.length > 0)) {
    return 'yes'
  }
  // No source left to ask, as when the last one was disabled mid-run, proves nothing.
  if (results.length === 0) {
    return 'unknown'
  }
  return results.some((r) => r.error !== null) ? 'unknown' : 'no'
}

// A series is checked by episode 1 of its first regular season. Null when TMDB has no such
// episode, or does not know the series.
async function targetFor(
  ctx: ModuleContext,
  title: AvailabilityTitle,
): Promise<DownloadTarget | null> {
  if (title.kind === 'movie') {
    return { kind: 'movie', tmdbMovieId: title.tmdbId }
  }
  const series = await tmdbClientFor(ctx).getSeries(title.tmdbId)
  const seasonNumbers = (series?.seasons ?? [])
    .filter((s) => s.seasonNumber > 0 && s.episodeCount > 0)
    .map((s) => s.seasonNumber)
  if (seasonNumbers.length === 0) {
    return null
  }
  return {
    kind: 'episode',
    tmdbSeriesId: title.tmdbId,
    seasonNumber: Math.min(...seasonNumbers),
    episodeNumber: 1,
  }
}
