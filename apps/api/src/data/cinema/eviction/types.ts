import type { cinemaEvictions } from '#/db/schemas/cinema/storage.js'

/**
 * Everything eviction ranking knows about one stored Cinema video. Rules read only these
 * facts, so a later rule can use more of them without new queries.
 */
export interface EvictionFile {
  mediaFileId: string
  /** The whole MP4, null for a file stored only as HLS pieces. */
  objectId: string | null
  movieId: string | null
  episodeId: string | null
  filename: string
  movieTitle: string | null
  /** Every claimed object the file owns, what evicting the file frees. */
  sizeBytes: bigint
  addedAt: Date
  /** True when a download job points at the file. Every other file is a hand upload. */
  downloaded: boolean
  /** A queued or downloading job exists for the file's movie or episode. */
  hasActiveJob: boolean
  /**
   * Playback and offline download links handed out for this file: when the last one was, and
   * how many and how many different people since the loader's activity cutoff.
   */
  playback: { lastAt: Date | null; plays: number; viewers: number }
  /** Latest update across viewers' progress on the file's movie or episode. */
  progress: { lastUnfinishedAt: Date | null; lastFinishedAt: Date | null }
  /** Requests since the activity cutoff on every job for the file's movie or episode. */
  requests: number
  /** Everyone with a request on any job for the file's movie or episode, at any time. */
  requesterIds: string[]
  /**
   * My List: how many viewers with Cinema access saved the file's movie or series since the
   * activity cutoff, counting only each viewer's newest saves, and the size of every stored file
   * of that movie or series, which the saves' points are split across.
   */
  myList: { savers: number; titleSizeBytes: bigint }
  episode: EvictionEpisode | null
}

/** Where an episode sits in its series' catalog. */
export interface EvictionEpisode {
  seriesId: string
  seriesTitle: string
  seasonNumber: number
  episodeNumber: number
  /** Lowest season above 0 in the series' catalog; specials are season 0. */
  lowestRegularSeasonNumber: number | null
  /** Latest finished progress on the catalog episode right before this one. */
  previousEpisodeLastFinishedAt: Date | null
}

export type EvictionRow = typeof cinemaEvictions.$inferSelect
export type NewEviction = typeof cinemaEvictions.$inferInsert

/** An eviction with the catalog title it names, when that title is still in the catalog. */
export interface EvictionListItem {
  eviction: EvictionRow
  movie: { tmdbId: number } | null
  episode: { seasonNumber: number; episodeNumber: number } | null
  series: { tmdbId: number } | null
}
