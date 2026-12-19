import type { ArtSlotRetry, ArtSlotUpdate } from '#/data/cinema/art.js'
import type { WatchProgressRow } from '#/data/cinema/watch-progress/types.js'
import type { cinemaMovies } from '#/db/schemas/cinema.js'

/** A movie row in cinema.movies. */
export type MovieRow = typeof cinemaMovies.$inferSelect

/** TMDB metadata fields written when creating or refreshing a movie row. */
export interface UpsertMovieInput {
  tmdbId: number
  title: string
  overview: string
  releaseYear: number | null
  runtimeMinutes: number | null
  posterPath: string | null
  backdropPath: string | null
  originalLanguage: string | null
}

/** A catalog movie with active art and the caller's progress. addedAt is null when it has no media file. */
export interface CatalogMovie {
  id: string
  tmdbId: number
  title: string
  overview: string
  releaseYear: number | null
  runtimeMinutes: number | null
  /** US age rating, null until details are stored or when TMDB has none. */
  ageRating: string | null
  /** TMDB vote average from 0 to 10, null when not stored or no one has voted. */
  tmdbScore: number | null
  posterObjectId: string | null
  backdropObjectId: string | null
  backdropFullObjectId: string | null
  createdAt: Date
  addedAt: Date | null
  progress: WatchProgressRow | null
}

/** A movie that has at least one playable media file. */
export interface PlayableMovie extends CatalogMovie {
  addedAt: Date
}

/** A caller's in-progress movie for the Continue Watching row, kept even after its file is removed. */
export interface ContinueWatchingMovie {
  movie: CatalogMovie
  progress: WatchProgressRow
}

/** A movie row whose stored poster or backdrop needs copying, replacing, or clearing. */
export interface MovieArtTarget {
  id: string
  createdAt: Date
  posterPath: string | null
  posterSyncedPath: string | null
  posterObjectId: string | null
  posterClaimActive: boolean
  posterRetry: ArtSlotRetry
  backdropPath: string | null
  backdropSyncedPath: string | null
  backdropObjectId: string | null
  backdropClaimActive: boolean
  backdropRetry: ArtSlotRetry
  backdropFullSyncedPath: string | null
  backdropFullObjectId: string | null
  backdropFullClaimActive: boolean
  backdropFullRetry: ArtSlotRetry
}

/** Poster and both backdrop updates written by updateMovieArt. */
export interface UpdateMovieArtInput {
  poster?: ArtSlotUpdate
  backdrop?: ArtSlotUpdate
  backdropFull?: ArtSlotUpdate
}

/** Result of updating stored art on a movie row. */
export interface UpdateMovieArtResult {
  movie: MovieRow
  applied: {
    poster: boolean
    backdrop: boolean
    backdropFull: boolean
  }
  replacedObjectIds: string[]
}

/** A movie the details worker may fetch now, with what it needs to fetch and order it. */
export interface MovieDetailsTarget {
  id: string
  tmdbId: number
  originalLanguage: string | null
  createdAt: Date
  detailsFailures: number
  /** Null when the movie has never been fetched. */
  detailsNextFetchAt: Date | null
}
