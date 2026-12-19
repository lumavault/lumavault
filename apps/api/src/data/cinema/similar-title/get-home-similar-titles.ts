import {
  getMovieQuery,
  toPlayableMovies,
} from '#/data/cinema/movie/get-movie-query.js'
import type { PlayableMovie } from '#/data/cinema/movie/types.js'
import {
  getSeriesQuery,
  toPlayableSeries,
} from '#/data/cinema/series/get-series-query.js'
import type { PlayableSeriesSummary } from '#/data/cinema/series/types.js'
import type { TitleRef } from '#/data/cinema/title.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { cinemaSimilarTitles } from '#/db/schemas/cinema/discovery.js'
import { and, asc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm'

/** A playable library title stored as similar to a seed, at its TMDB position. */
export interface HomeSimilarTitle<T> {
  seed: TitleRef
  position: number
  title: T
}

interface Options {
  userId: string
  seeds: TitleRef[]
}

const ownerColumns = {
  seedMovieId: cinemaSimilarTitles.movieId,
  seedSeriesId: cinemaSimilarTitles.seriesId,
  position: cinemaSimilarTitles.position,
}

// Similar rows owned by any of the seeds, or null when there are none.
function ownedBySeeds(seeds: TitleRef[]) {
  const idsOf = (kind: TitleRef['kind']) =>
    seeds.filter((seed) => seed.kind === kind).map((seed) => seed.id)
  const movieIds = idsOf('movie')
  const seriesIds = idsOf('series')
  const conditions = [
    movieIds.length > 0 ? inArray(cinemaSimilarTitles.movieId, movieIds) : null,
    seriesIds.length > 0
      ? inArray(cinemaSimilarTitles.seriesId, seriesIds)
      : null,
  ].filter((condition) => condition !== null)
  return conditions.length > 0 ? or(...conditions) : null
}

function toHomeSimilar<T>(
  row: {
    seedMovieId: string | null
    seedSeriesId: string | null
    position: number
  },
  title: T,
): HomeSimilarTitle<T> {
  const seed: TitleRef = row.seedMovieId
    ? { kind: 'movie', id: row.seedMovieId }
    : { kind: 'series', id: row.seedSeriesId! }
  return { seed, position: row.position, title }
}

/**
 * Playable library movies stored as similar to any seed, matched by kind and TMDB ID, that
 * the viewer never finished. Ordered by TMDB position.
 */
export async function getHomeSimilarMovies(
  db: DbOrTx,
  options: Options,
): Promise<HomeSimilarTitle<PlayableMovie>[]> {
  const owned = ownedBySeeds(options.seeds)
  if (!owned) {
    return []
  }
  const { query, hasFile } = getMovieQuery(db, options.userId, ownerColumns)
  const rows = await query
    .innerJoin(
      cinemaSimilarTitles,
      and(
        eq(cinemaSimilarTitles.kind, 'movie'),
        eq(cinemaSimilarTitles.tmdbId, cinemaMovies.tmdbId),
      ),
    )
    .where(
      and(
        owned,
        hasFile,
        or(
          isNull(cinemaWatchProgress.id),
          eq(cinemaWatchProgress.watchCount, 0),
        ),
      ),
    )
    .orderBy(asc(cinemaSimilarTitles.position), asc(cinemaMovies.id))
  return rows.flatMap((row) =>
    toPlayableMovies([row]).map((movie) => toHomeSimilar(row, movie)),
  )
}

// Per series, its playable episodes the viewer finished at least once.
function finishedEpisodes(db: DbOrTx, userId: string) {
  return db
    .select({
      seriesId: cinemaEpisodes.seriesId,
      count: sql<number>`count(distinct ${cinemaEpisodes.id})::int`.as(
        'finished_episode_count',
      ),
    })
    .from(cinemaEpisodes)
    .innerJoin(
      cinemaMediaFiles,
      eq(cinemaMediaFiles.episodeId, cinemaEpisodes.id),
    )
    .innerJoin(
      cinemaWatchProgress,
      and(
        eq(cinemaWatchProgress.episodeId, cinemaEpisodes.id),
        eq(cinemaWatchProgress.userId, userId),
        gt(cinemaWatchProgress.watchCount, 0),
      ),
    )
    .groupBy(cinemaEpisodes.seriesId)
    .as('finished_episodes')
}

/**
 * Library series with a playable episode stored as similar to any seed, matched by kind and
 * TMDB ID, with at least one playable episode the viewer never finished. Ordered by TMDB
 * position. The card's watched count only covers episodes finished right now, so the
 * finished-once count is worked out here.
 */
export async function getHomeSimilarSeries(
  db: DbOrTx,
  options: Options,
): Promise<HomeSimilarTitle<PlayableSeriesSummary>[]> {
  const owned = ownedBySeeds(options.seeds)
  if (!owned) {
    return []
  }
  const { query, stats } = getSeriesQuery(
    db,
    options.userId,
    true,
    ownerColumns,
  )
  const finished = finishedEpisodes(db, options.userId)
  const rows = await query
    .innerJoin(
      cinemaSimilarTitles,
      and(
        eq(cinemaSimilarTitles.kind, 'series'),
        eq(cinemaSimilarTitles.tmdbId, cinemaSeries.tmdbId),
      ),
    )
    .leftJoin(finished, eq(finished.seriesId, cinemaSeries.id))
    .where(
      and(
        owned,
        sql`coalesce(${finished.count}, 0) < ${stats.totalEpisodeCount}`,
      ),
    )
    .orderBy(asc(cinemaSimilarTitles.position), asc(cinemaSeries.id))
  return rows.flatMap((row) =>
    toPlayableSeries([row]).map((series) => toHomeSimilar(row, series)),
  )
}
