import type { TitleKind } from '#/data/cinema/title.js'

/** A movie or series named by kind and TMDB ID, in the library or not. */
export interface AvailabilityTitle {
  kind: TitleKind
  tmdbId: number
}

/**
 * What one check found. unknown means no source offered a stream but a source or TMDB failed,
 * so the last yes or no stands and only the next due time moves.
 */
export type AvailabilityAnswer = 'yes' | 'no' | 'unknown'

/** One check's answer for a title and when that title is next due. */
export interface AvailabilityCheck {
  title: AvailabilityTitle
  answer: AvailabilityAnswer
  dueAt: Date
}
