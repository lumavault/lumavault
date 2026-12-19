import {
  getTitleIdsCreditingName,
  getTitleIdsCreditingPerson,
} from '#/data/cinema/credit/get-credit.js'
import {
  titleCursorOf,
  titleMatchGroup,
  titleSortAfter,
  titleSortKey,
  titleSortOrder,
  titleSortValue,
  type TitleCursor,
  type TitleListOptions,
  type TitleSortColumns,
} from '#/data/cinema/title-sort.js'
import { likeContains } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies } from '#/db/schemas/cinema.js'
import { cinemaTitleGenres } from '#/db/schemas/cinema/discovery.js'
import { and, eq, ilike, inArray, or } from 'drizzle-orm'

import { getMovieQuery, toCatalogMovie } from './get-movie-query.js'
import type { CatalogMovie } from './types.js'

/**
 * A cursor-paged slice of movies in the chosen sort, with optional text search and genre and
 * person filters. Only playable movies are listed unless includeEvicted is set. Each movie
 * comes with its cursor, so the caller can merge it with series.
 */
export async function getMoviesPage(
  db: DbOrTx,
  options: TitleListOptions,
): Promise<{ movie: CatalogMovie; cursor: TitleCursor }[]> {
  const titleKey = titleSortKey(cinemaMovies.title)
  const titleMatch = options.query
    ? ilike(cinemaMovies.title, likeContains(options.query))
    : undefined
  const group = titleMatchGroup(titleMatch)
  const { query, movieFiles, hasFile } = getMovieQuery(db, options.userId, {
    titleKey,
    group,
  })
  const columns: TitleSortColumns = {
    group: titleMatch ? group : undefined,
    value: titleSortValue(options.sort, {
      addedAt: movieFiles.addedAt,
      year: cinemaMovies.releaseYear,
      score: cinemaMovies.tmdbScore,
    }),
    titleKey,
    id: cinemaMovies.id,
  }
  const rows = await query
    .where(
      and(
        options.includeEvicted ? undefined : hasFile,
        options.query
          ? or(
              titleMatch,
              inArray(
                cinemaMovies.id,
                getTitleIdsCreditingName(db, 'movieId', options.query),
              ),
            )
          : undefined,
        options.genreId
          ? inArray(
              cinemaMovies.id,
              db
                .select({ id: cinemaTitleGenres.movieId })
                .from(cinemaTitleGenres)
                .where(eq(cinemaTitleGenres.genreId, options.genreId)),
            )
          : undefined,
        options.personId
          ? inArray(
              cinemaMovies.id,
              getTitleIdsCreditingPerson(db, 'movieId', options.personId),
            )
          : undefined,
        options.after ? titleSortAfter(columns, options.after) : undefined,
      ),
    )
    .orderBy(...titleSortOrder(columns))
    .limit(options.limit)
  return rows.map((row) => {
    const movie = toCatalogMovie(row)
    return {
      movie,
      cursor: titleCursorOf(options.sort, {
        id: movie.id,
        group: row.group,
        addedAt: movie.addedAt,
        year: movie.releaseYear,
        score: movie.tmdbScore,
        titleKey: row.titleKey,
      }),
    }
  })
}
