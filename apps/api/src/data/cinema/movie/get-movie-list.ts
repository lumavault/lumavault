import {
  keysetBeforeTz,
  keysetOrderDesc,
  likeContains,
  type PageCursor,
} from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies } from '#/db/schemas/cinema.js'
import { cinemaTitleGenres } from '#/db/schemas/cinema/discovery.js'
import { and, eq, ilike, inArray } from 'drizzle-orm'

import { getMovieQuery, toPlayableMovies } from './get-movie-query.js'
import type { PlayableMovie } from './types.js'

/**
 * A cursor-paged slice of playable movies, newest media file first, with optional title search
 * and genre filter.
 * The cursor's createdAt is the movie's latest file time.
 */
export async function getRecentlyAddedMoviesPage(
  db: DbOrTx,
  options: {
    userId: string
    query?: string
    genreId?: string
    after?: PageCursor
    limit: number
  },
): Promise<PlayableMovie[]> {
  const { query, movieFiles, hasFile } = getMovieQuery(db, options.userId)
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
        options.after
          ? keysetBeforeTz(movieFiles.addedAt, cinemaMovies.id, options.after)
          : undefined,
      ),
    )
    .orderBy(...keysetOrderDesc(movieFiles.addedAt, cinemaMovies.id))
    .limit(options.limit)
  return toPlayableMovies(rows)
}
