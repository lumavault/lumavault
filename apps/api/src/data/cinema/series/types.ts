import type { ArtSlotRetry, ArtSlotUpdate } from '#/data/cinema/art.js'
import type { cinemaSeries } from '#/db/schemas/cinema.js'

/** A series row in cinema.series. */
export type SeriesRow = typeof cinemaSeries.$inferSelect

/** TMDB metadata fields written when creating or refreshing a series row. */
export interface UpsertSeriesInput {
  tmdbId: number
  title: string
  overview: string
  firstAirYear: number | null
  posterPath: string | null
  backdropPath: string | null
  originalLanguage: string | null
}

/** Series identity and active art object IDs, used when attaching series info to episodes. */
export interface SeriesHeader {
  id: string
  title: string
  posterObjectId: string | null
  backdropObjectId: string | null
}

/** A series once in the library, with active art and the caller's episode counts. addedAt is null when no episode has a file. */
export interface CatalogSeriesSummary extends SeriesHeader {
  backdropFullObjectId: string | null
  tmdbId: number
  overview: string
  firstAirYear: number | null
  /** US age rating, null until details are stored or when TMDB has none. */
  ageRating: string | null
  /** TMDB vote average from 0 to 10, null when not stored or no one has voted. */
  tmdbScore: number | null
  watchedEpisodeCount: number
  totalEpisodeCount: number
  totalSizeBytes: bigint
  createdAt: Date
  addedAt: Date | null
}

/** A series with at least one playable episode, counted over its playable episodes. */
export interface PlayableSeriesSummary extends CatalogSeriesSummary {
  addedAt: Date
}

/** A series row whose stored poster or backdrop needs copying, replacing, or clearing. */
export interface SeriesArtTarget {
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

/** Poster and both backdrop updates written by updateSeriesArt. */
export interface UpdateSeriesArtInput {
  poster?: ArtSlotUpdate
  backdrop?: ArtSlotUpdate
  backdropFull?: ArtSlotUpdate
}

/** Result of updating stored art on a series row. */
export interface UpdateSeriesArtResult {
  series: SeriesRow
  applied: {
    poster: boolean
    backdrop: boolean
    backdropFull: boolean
  }
  replacedObjectIds: string[]
}

/** A series the details worker may fetch now, with what it needs to fetch and order it. */
export interface SeriesDetailsTarget {
  id: string
  tmdbId: number
  originalLanguage: string | null
  createdAt: Date
  detailsFailures: number
  /** Null when the series has never been fetched. */
  detailsNextFetchAt: Date | null
}
