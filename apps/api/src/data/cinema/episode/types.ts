import type { ArtSlotUpdate } from '#/data/cinema/art.js'
import type { WatchProgressRow } from '#/data/cinema/watch-progress/types.js'
import type { cinemaEpisodes } from '#/db/schemas/cinema.js'

/** An episode row in cinema.episodes. */
export type EpisodeRow = typeof cinemaEpisodes.$inferSelect

/** TMDB metadata fields written when creating or refreshing an episode row. */
export interface UpsertEpisodeInput {
  seriesId: string
  tmdbId: number
  seasonNumber: number
  episodeNumber: number
  title: string
  overview: string
  runtimeMinutes: number | null
  airDate: string | null
  stillPath: string | null
}

/** A catalog episode with active still art and the caller's progress. addedAt is null when it has no media file. */
export interface CatalogEpisode {
  id: string
  seriesId: string
  tmdbId: number
  seasonNumber: number
  episodeNumber: number
  title: string
  overview: string
  runtimeMinutes: number | null
  stillObjectId: string | null
  airDate: string | null
  addedAt: Date | null
  progress: WatchProgressRow | null
}

/** An episode with at least one playable media file. */
export interface PlayableEpisode extends CatalogEpisode {
  addedAt: Date
}

/** An in-progress or queued next-up episode for the caller's Continue Watching row, kept even after its file is removed. */
export interface ContinueWatchingEpisodeRow {
  seriesId: string
  seriesTitle: string
  seriesPosterObjectId: string | null
  seriesBackdropObjectId: string | null
  episode: CatalogEpisode
  /** False when the episode has no media file left to play. */
  available: boolean
  /** Null when the entry is a queued next unwatched episode. */
  progress: WatchProgressRow | null
  /** Activity timestamp used to order Continue Watching across movies and series. */
  activityAt: Date
}

/** An episode row whose stored still needs copying, replacing, or clearing. */
export interface EpisodeArtTarget {
  id: string
  createdAt: Date
  stillPath: string | null
  stillSyncedPath: string | null
  stillObjectId: string | null
  stillClaimActive: boolean
}

/** Episode still update written by updateEpisodeArt. */
export interface UpdateEpisodeArtInput {
  still?: ArtSlotUpdate
}

/** Result of updating stored still art on an episode row. */
export interface UpdateEpisodeArtResult {
  episode: EpisodeRow
  applied: {
    still: boolean
  }
  replacedObjectIds: string[]
}
