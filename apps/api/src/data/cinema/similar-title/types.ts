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

/** A stored similar title the library cannot play, as the similar row describes it. */
export type OutsideSimilarTitle = Omit<SimilarTitle, 'libraryId'>

/**
 * A similar title with the active poster and backdrop object IDs of its library title, so a
 * page shows stored art for titles in the library. Both are null outside the library.
 */
export interface SimilarTitleWithArt extends SimilarTitle {
  posterObjectId: string | null
  backdropObjectId: string | null
}

/** What a stored similar title knows about itself: enough for a page header. */
export type SimilarTitleBasics = Pick<
  SimilarTitle,
  'title' | 'year' | 'overview' | 'posterPath' | 'backdropPath'
>
