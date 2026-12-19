import type { DbOrTx } from '#/db/index.js'
import { cinemaEpisodes, cinemaMediaFiles } from '#/db/schemas/cinema.js'
import {
  cinemaGenres,
  cinemaTitleGenres,
} from '#/db/schemas/cinema/discovery.js'
import { asc, desc, eq, gte, inArray, isNotNull, or, sql } from 'drizzle-orm'

import type { GenreRow } from './types.js'

/** A genre with how many playable library titles it holds. */
export interface GenreTitleCount extends Pick<GenreRow, 'id' | 'name'> {
  titleCount: number
}

/**
 * Genres by how many playable movies plus series they hold, most first, ties by name.
 * Genres with no playable title, or fewer than minTitles, are left out.
 */
export async function getGenreTitleCounts(
  db: DbOrTx,
  options: { minTitles?: number; limit?: number } = {},
): Promise<GenreTitleCount[]> {
  const playableMovies = db
    .select({ id: cinemaMediaFiles.movieId })
    .from(cinemaMediaFiles)
    .where(isNotNull(cinemaMediaFiles.movieId))
  const playableSeries = db
    .select({ id: cinemaEpisodes.seriesId })
    .from(cinemaEpisodes)
    .innerJoin(
      cinemaMediaFiles,
      eq(cinemaMediaFiles.episodeId, cinemaEpisodes.id),
    )
  // Each title links to a genre at most once, so counting links counts distinct titles.
  const titleCount = sql<number>`count(*)::int`
  const query = db
    .select({ id: cinemaGenres.id, name: cinemaGenres.name, titleCount })
    .from(cinemaGenres)
    .innerJoin(
      cinemaTitleGenres,
      eq(cinemaTitleGenres.genreId, cinemaGenres.id),
    )
    .where(
      or(
        inArray(cinemaTitleGenres.movieId, playableMovies),
        inArray(cinemaTitleGenres.seriesId, playableSeries),
      ),
    )
    .groupBy(cinemaGenres.id)
    .having(
      options.minTitles === undefined
        ? undefined
        : gte(titleCount, options.minTitles),
    )
    .orderBy(desc(titleCount), asc(cinemaGenres.name), asc(cinemaGenres.id))
    .$dynamic()
  return options.limit === undefined ? query : query.limit(options.limit)
}
