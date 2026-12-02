// Asks every enabled source add-on for streams of one title. Shared by CheckRequestable and
// ListCandidates; it registers no RPCs itself.
import { listEnabledSources } from '#/data/cinema/source/get-source.js'
import type { SourceRow } from '#/data/cinema/source/types.js'
import { recordSourceCheck } from '#/data/cinema/source/update-source.js'
import {
  AddonError,
  type AddonCandidate,
  type AddonStreamTarget,
} from '#/lib/addons/index.js'
import { createTmdbClient } from '#/lib/tmdb/index.js'
import {
  withCatalogErrors,
  type CatalogMatchTarget,
} from '#/routers/cinema/convert.js'
import type { ModuleContext } from '#/server/modules.js'

import { SOURCE_CHECK_TIMEOUT_MS } from './constants.js'

/** What one enabled source offered. Empty when it failed or timed out. */
export interface SourceStreams {
  source: SourceRow
  candidates: AddonCandidate[]
}

/**
 * Asks every enabled source in parallel and records each one's health. A slow or broken
 * source counts as offering nothing. A title without an IMDb ID or a TMDB entry asks no source.
 */
export async function fetchSourceStreams(
  ctx: ModuleContext,
  target: CatalogMatchTarget,
): Promise<SourceStreams[]> {
  const streamTarget = await toStreamTarget(ctx, target)
  if (!streamTarget) {
    return []
  }
  const sources = await listEnabledSources(ctx.db)
  return Promise.all(
    sources.map((source) => askSource(ctx, source, streamTarget)),
  )
}

// Looks up the IMDb ID add-ons need and the TMDB name used to check each stream's title.
async function toStreamTarget(
  ctx: ModuleContext,
  target: CatalogMatchTarget,
): Promise<AddonStreamTarget | null> {
  const tmdb = ctx.tmdb ?? createTmdbClient({ apiKey: ctx.config.tmdbApiKey })
  if (target.kind === 'movie') {
    const [imdbId, movie] = await withCatalogErrors(() =>
      Promise.all([
        tmdb.getMovieImdbId(target.tmdbMovieId),
        tmdb.getMovie(target.tmdbMovieId),
      ]),
    )
    return imdbId && movie
      ? { kind: 'movie', imdbId, title: movie.title }
      : null
  }
  const [imdbId, series] = await withCatalogErrors(() =>
    Promise.all([
      tmdb.getSeriesImdbId(target.tmdbSeriesId),
      tmdb.getSeries(target.tmdbSeriesId),
    ]),
  )
  return imdbId && series
    ? {
        kind: 'series',
        imdbId,
        title: series.title,
        season: target.seasonNumber,
        episode: target.episodeNumber,
      }
    : null
}

async function askSource(
  ctx: ModuleContext,
  source: SourceRow,
  target: AddonStreamTarget,
): Promise<SourceStreams> {
  let candidates: AddonCandidate[] = []
  let error: string | null = null
  try {
    candidates = await withDeadline(
      ctx.addons.getStreams(source.manifestUrl, target),
      SOURCE_CHECK_TIMEOUT_MS,
    )
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  }
  await recordSourceCheck(ctx.db, source.id, { checkedAt: new Date(), error })
  return { source, candidates }
}

// Caps the whole call, retries included, so one stuck source cannot hold up the reply.
async function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new AddonError('timeout', 'Add-on did not answer in time')),
      ms,
    )
  })
  try {
    return await Promise.race([promise, deadline])
  } finally {
    clearTimeout(timer)
  }
}
