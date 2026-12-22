import { getEpisodeSeriesId } from '#/data/cinema/episode/get-episode.js'
import { getMovieLanguageById } from '#/data/cinema/movie/get-movie.js'
import { updateMovieOriginalLanguage } from '#/data/cinema/movie/update-movie.js'
import { getSeriesLanguageById } from '#/data/cinema/series/get-series.js'
import { updateSeriesOriginalLanguage } from '#/data/cinema/series/update-series.js'
import type { AudioTitle } from '#/data/cinema/title-audio/types.js'
import type { WatchProgressTarget } from '#/data/cinema/watch-progress/types.js'
import { log } from '#/lib/logger.js'
import { TmdbError } from '#/lib/tmdb/index.js'
import type { ModuleContext } from '#/server/modules.js'

import { resolveTmdb } from './index.js'

/**
 * The original language of a movie, or of an episode's series, as an ISO 639-1 code. Titles
 * added before the language was stored get it from TMDB once and keep it. Returns null when
 * unknown, including when TMDB fails, so playback never waits on TMDB being healthy.
 */
export async function getOriginalLanguage(
  ctx: Pick<ModuleContext, 'db' | 'tmdb' | 'config'>,
  target: WatchProgressTarget,
): Promise<string | null> {
  if (target.kind === 'movie') {
    const movie = await getMovieLanguageById(ctx.db, target.id)
    if (!movie) {
      return null
    }
    if (movie.originalLanguage) {
      return movie.originalLanguage
    }
    const fetched = await lookUpOriginalLanguage(ctx, {
      kind: 'movie',
      tmdbId: movie.tmdbId,
    })
    if (fetched) {
      await updateMovieOriginalLanguage(ctx.db, target.id, fetched)
    }
    return fetched
  }

  const seriesId = await getEpisodeSeriesId(ctx.db, target.id)
  const series = seriesId ? await getSeriesLanguageById(ctx.db, seriesId) : null
  if (!seriesId || !series) {
    return null
  }
  if (series.originalLanguage) {
    return series.originalLanguage
  }
  const fetched = await lookUpOriginalLanguage(ctx, {
    kind: 'series',
    tmdbId: series.tmdbId,
  })
  if (fetched) {
    await updateSeriesOriginalLanguage(ctx.db, seriesId, fetched)
  }
  return fetched
}

/**
 * The original language TMDB gives a movie or series, in the library or not, or null when TMDB
 * does not know it or fails. The shared TMDB client remembers answers for a day.
 */
export async function lookUpOriginalLanguage(
  ctx: Pick<ModuleContext, 'tmdb' | 'config'>,
  title: AudioTitle,
): Promise<string | null> {
  const tmdb = resolveTmdb(ctx)
  try {
    return title.kind === 'movie'
      ? await tmdb.getMovieOriginalLanguage(title.tmdbId)
      : await tmdb.getSeriesOriginalLanguage(title.tmdbId)
  } catch (err) {
    // Without a TMDB key there is nothing to look up, and every play would log it.
    if (err instanceof TmdbError && err.reason === 'not_configured') {
      return null
    }
    log().error({ err }, 'failed to look up original language on TMDB')
    return null
  }
}
