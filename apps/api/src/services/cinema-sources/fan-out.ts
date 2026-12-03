// Asks every enabled source add-on for streams of one title. Shared by the availability RPCs
// and the candidate worker.
import type { DownloadTarget } from '#/data/cinema/download-job/types.js'
import { listEnabledSources } from '#/data/cinema/source/get-source.js'
import type { SourceRow } from '#/data/cinema/source/types.js'
import { recordSourceCheck } from '#/data/cinema/source/update-source.js'
import {
  AddonError,
  type AddonCandidate,
  type AddonStreamTarget,
} from '#/lib/addons/index.js'
import { createTmdbClient, type TmdbClient } from '#/lib/tmdb/index.js'
import type { ModuleContext } from '#/server/modules.js'

import { SOURCE_CHECK_TIMEOUT_MS } from './constants.js'

/** What one enabled source offered. Empty when it failed or timed out, with error set. */
export interface SourceStreams {
  source: SourceRow
  candidates: AddonCandidate[]
  error: string | null
}

/** The context's TMDB client, or one built from config when tests did not inject one. */
export function tmdbClientFor(
  ctx: Pick<ModuleContext, 'tmdb' | 'config'>,
): TmdbClient {
  return ctx.tmdb ?? createTmdbClient({ apiKey: ctx.config.tmdbApiKey })
}

/**
 * Asks every enabled source in parallel and records each one's health. A slow or broken
 * source counts as offering nothing. Returns null for a title without an IMDb ID or a TMDB
 * entry, since add-ons cannot look it up. TMDB failures are thrown as TmdbError.
 */
export async function fetchSourceStreams(
  ctx: ModuleContext,
  target: DownloadTarget,
): Promise<SourceStreams[] | null> {
  const streamTarget = await toStreamTarget(tmdbClientFor(ctx), target)
  if (!streamTarget) {
    return null
  }
  const sources = await listEnabledSources(ctx.db)
  return Promise.all(
    sources.map((source) => askSource(ctx, source, streamTarget)),
  )
}

// Looks up the IMDb ID add-ons need and the TMDB name used to check each stream's title.
async function toStreamTarget(
  tmdb: TmdbClient,
  target: DownloadTarget,
): Promise<AddonStreamTarget | null> {
  if (target.kind === 'movie') {
    const [imdbId, movie] = await Promise.all([
      tmdb.getMovieImdbId(target.tmdbMovieId),
      tmdb.getMovie(target.tmdbMovieId),
    ])
    return imdbId && movie
      ? { kind: 'movie', imdbId, title: movie.title }
      : null
  }
  const [imdbId, series] = await Promise.all([
    tmdb.getSeriesImdbId(target.tmdbSeriesId),
    tmdb.getSeries(target.tmdbSeriesId),
  ])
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
  return { source, candidates, error }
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
