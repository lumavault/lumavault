import { getEpisodeSeriesId } from '#/data/cinema/episode/get-episode.js'
import { getMovieOriginalLanguage } from '#/data/cinema/movie/get-movie.js'
import { getSeriesOriginalLanguage } from '#/data/cinema/series/get-series.js'
import type { WatchProgressTarget } from '#/data/cinema/watch-progress/types.js'
import type { DbOrTx } from '#/db/index.js'

/**
 * The stored original language of a movie, or of an episode's series, as an ISO 639-1 code, or
 * null when unknown.
 */
export async function getOriginalLanguage(
  db: DbOrTx,
  target: WatchProgressTarget,
): Promise<string | null> {
  if (target.kind === 'movie') {
    return getMovieOriginalLanguage(db, target.id)
  }
  const seriesId = await getEpisodeSeriesId(db, target.id)
  return seriesId ? getSeriesOriginalLanguage(db, seriesId) : null
}
