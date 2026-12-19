import { getMoviesDueForDetails } from '#/data/cinema/movie/get-movie-details.js'
import {
  updateMovieDetails,
  updateMovieDetailsFailure,
} from '#/data/cinema/movie/update-movie-details.js'
import { getSeriesDueForDetails } from '#/data/cinema/series/get-series-details.js'
import {
  updateSeriesDetails,
  updateSeriesDetailsFailure,
} from '#/data/cinema/series/update-series-details.js'
import type { DbOrTx } from '#/db/index.js'
import {
  createTmdbClient,
  TmdbError,
  type TmdbClient,
} from '#/lib/tmdb/index.js'
import type { ModuleContext } from '#/server/modules.js'
import { ZodError } from 'zod'

import { DETAILS_BATCH_SIZE } from './constants.js'

export interface DetailsSweepOptions {
  batchSize?: number
  now?: () => number
  shouldStop?: () => boolean
  onError?: (err: unknown) => void
}

export interface DetailsSweepSummary {
  fetched: number
  failed: number
  /** True when TMDB was rate limiting or down, so the run stopped early. */
  stoppedByTmdb: boolean
  /** True when no TMDB key is set, so nothing was fetched. */
  notConfigured: boolean
}

interface DueTitle {
  kind: 'movie' | 'series'
  id: string
  tmdbId: number
  originalLanguage: string | null
  createdAt: Date
  detailsNextFetchAt: Date | null
}

const TITLE_KINDS = {
  movie: {
    fetch: (tmdb: TmdbClient, t: DueTitle) =>
      tmdb.getMovieTitleDetails(t.tmdbId, {
        originalLanguage: t.originalLanguage,
      }),
    save: updateMovieDetails,
    saveFailure: updateMovieDetailsFailure,
  },
  series: {
    fetch: (tmdb: TmdbClient, t: DueTitle) =>
      tmdb.getSeriesTitleDetails(t.tmdbId, {
        originalLanguage: t.originalLanguage,
      }),
    save: updateSeriesDetails,
    saveFailure: updateSeriesDetailsFailure,
  },
}

// Never-fetched titles first, newest first, then past-due ones, earliest first, across both kinds.
function compareDue(a: DueTitle, b: DueTitle): number {
  if (!a.detailsNextFetchAt || !b.detailsNextFetchAt) {
    if (a.detailsNextFetchAt) return 1
    if (b.detailsNextFetchAt) return -1
    return b.createdAt.getTime() - a.createdAt.getTime()
  }
  return a.detailsNextFetchAt.getTime() - b.detailsNextFetchAt.getTime()
}

// A rate limit or TMDB being down stops the run; a bad answer about one title is that title's failure.
function stopsRun(err: unknown): boolean {
  if (!(err instanceof TmdbError)) {
    return false
  }
  if (err.reason === 'rate_limited') {
    return true
  }
  if (err.status === undefined) {
    return !(err.cause instanceof ZodError)
  }
  // A rejected API key fails every title alike, so it stops the run like an outage.
  return err.status >= 500 || err.status === 401 || err.status === 403
}

async function getDueTitles(
  db: DbOrTx,
  now: Date,
  limit: number,
): Promise<DueTitle[]> {
  const [movies, series] = await Promise.all([
    getMoviesDueForDetails(db, { now, limit }),
    getSeriesDueForDetails(db, { now, limit }),
  ])
  return [
    ...movies.map((m) => ({ ...m, kind: 'movie' as const })),
    ...series.map((s) => ({ ...s, kind: 'series' as const })),
  ]
    .sort(compareDue)
    .slice(0, limit)
}

/**
 * Runs one pass over movies and series whose TMDB details are due, evicted ones included:
 * one TMDB lookup and one save per title, up to batchSize titles. A title's own failure backs
 * off; a TMDB rate limit or outage stops the run and leaves the rest due for the next one.
 */
export async function fetchDueCinemaDetails(
  ctx: Pick<ModuleContext, 'db' | 'config' | 'tmdb'>,
  options: DetailsSweepOptions = {},
): Promise<DetailsSweepSummary> {
  const summary: DetailsSweepSummary = {
    fetched: 0,
    failed: 0,
    stoppedByTmdb: false,
    notConfigured: false,
  }
  if (!ctx.config.tmdbApiKey?.trim()) {
    summary.notConfigured = true
    return summary
  }
  const tmdb = ctx.tmdb ?? createTmdbClient({ apiKey: ctx.config.tmdbApiKey })
  const now = () => new Date((options.now ?? Date.now)())
  const due = await getDueTitles(
    ctx.db,
    now(),
    options.batchSize ?? DETAILS_BATCH_SIZE,
  )

  for (const title of due) {
    if (options.shouldStop?.()) {
      break
    }
    const kind = TITLE_KINDS[title.kind]
    try {
      const details = await kind.fetch(tmdb, title)
      if (details) {
        if (await kind.save(ctx.db, title.id, details, now())) {
          summary.fetched += 1
        }
        continue
      }
      // A title TMDB no longer knows keeps what it has and is tried again after the backoff.
    } catch (err) {
      if (err instanceof TmdbError && err.reason === 'not_configured') {
        summary.notConfigured = true
        return summary
      }
      options.onError?.(err)
      if (stopsRun(err)) {
        summary.stoppedByTmdb = true
        return summary
      }
    }
    summary.failed += 1
    await kind
      .saveFailure(ctx.db, title.id, now())
      .catch((saveErr: unknown) => options.onError?.(saveErr))
  }
  return summary
}
