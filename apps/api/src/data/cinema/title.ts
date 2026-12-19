import type { cinemaTitleKind } from '#/db/schemas/cinema/discovery.js'
import { eq, type SQL } from 'drizzle-orm'
import type { PgColumn } from 'drizzle-orm/pg-core'

/** Whether a row belongs to a movie or a series. */
export type TitleKind = (typeof cinemaTitleKind.enumValues)[number]

/** One movie or series, by its library ID. */
export interface TitleRef {
  kind: TitleKind
  id: string
}

/** The movieId and seriesId values for a new row that belongs to this title. */
export function titleOwner(title: TitleRef): {
  movieId: string | null
  seriesId: string | null
} {
  return title.kind === 'movie'
    ? { movieId: title.id, seriesId: null }
    : { movieId: null, seriesId: title.id }
}

/** Matches the rows of a table with movie_id and series_id columns that belong to this title. */
export function belongsToTitle(
  table: { movieId: PgColumn; seriesId: PgColumn },
  title: TitleRef,
): SQL {
  return eq(title.kind === 'movie' ? table.movieId : table.seriesId, title.id)
}
