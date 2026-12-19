import {
  titleCursorOf,
  titleSortAfter,
  titleSortKey,
  titleSortOrder,
  titleSortValue,
  type TitleCursor,
  type TitleSortColumns,
  type TitleSortKind,
} from '#/data/cinema/title-sort.js'
import { likeContains } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies } from '#/db/schemas/cinema.js'
import { cinemaTitleGenres } from '#/db/schemas/cinema/discovery.js'
import { and, eq, ilike, inArray } from 'drizzle-orm'

import { getMovieQuery, toPlayableMovies } from './get-movie-query.js'
import type { PlayableMovie } from './types.js'

/**
 * A cursor-paged slice of playable movies in the chosen sort, with optional title search and
 * genre filter. Each movie comes with its cursor, so the caller can merge it with series.
 */
export async function getMoviesPage(
  db: DbOrTx,
  options: {
    userId: string
    query?: string
    genreId?: string
    sort: TitleSortKind
    after?: TitleCursor
    limit: number
  },
): Promise<{ movie: PlayableMovie; cursor: TitleCursor }[]> {
  const titleKey = titleSortKey(cinemaMovies.title)
  const { query, movieFiles, hasFile } = getMovieQuery(db, options.userId, {
    titleKey,
  })
  const columns: TitleSortColumns = {
    value: titleSortValue(options.sort, {
      addedAt: movieFiles.addedAt,
      year: cinemaMovies.releaseYear,
      score: cinemaMovies.tmdbScore,
    }),
    titleKey,
    id: cinemaMovies.id,
  }
  const pattern = options.query ? likeContains(options.query) : undefined
  const rows = await query
    .where(
      and(
        hasFile,
        pattern ? ilike(cinemaMovies.title, pattern) : undefined,
        options.genreId
          ? inArray(
              cinemaMovies.id,
              db
                .select({ id: cinemaTitleGenres.movieId })
                .from(cinemaTitleGenres)
                .where(eq(cinemaTitleGenres.genreId, options.genreId)),
            )
          : undefined,
        options.after ? titleSortAfter(columns, options.after) : undefined,
      ),
    )
    .orderBy(...titleSortOrder(columns))
    .limit(options.limit)
  return rows.flatMap((row) =>
    toPlayableMovies([row]).map((movie) => ({
      movie,
      cursor: titleCursorOf(options.sort, {
        id: movie.id,
        addedAt: movie.addedAt,
        year: movie.releaseYear,
        score: movie.tmdbScore,
        titleKey: row.titleKey,
      }),
    })),
  )
}
