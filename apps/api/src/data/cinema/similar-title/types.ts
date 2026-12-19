import type { TitleKind } from '#/data/cinema/title.js'
import type { cinemaSimilarTitles } from '#/db/schemas/cinema/discovery.js'

/** A row in cinema.similar_titles: one TMDB title similar to a movie or series, at a position. */
export type SimilarTitleRow = typeof cinemaSimilarTitles.$inferSelect

/**
 * A stored similar or outside title, in the library or not. libraryId is the movie or series
 * ID when a title of the same kind and TMDB ID has a playable file, otherwise null.
 */
export interface SimilarTitle {
  kind: TitleKind
  tmdbId: number
  title: string
  year: number | null
  overview: string
  posterPath: string | null
  backdropPath: string | null
  libraryId: string | null
}
