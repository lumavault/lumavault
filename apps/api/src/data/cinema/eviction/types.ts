/**
 * Everything eviction ranking knows about one stored Cinema video. Rules read only these
 * facts, so a later rule can use more of them without new queries.
 */
export interface EvictionFile {
  mediaFileId: string
  objectId: string
  movieId: string | null
  episodeId: string | null
  /** Video plus its subtitle tracks, what evicting the file frees. */
  sizeBytes: bigint
  addedAt: Date
  /** True when a download job points at the file. Every other file is a hand upload. */
  downloaded: boolean
  /** A queued or downloading job exists for the file's movie or episode. */
  hasActiveJob: boolean
  /** Playback and offline download links handed out for this file. */
  playback: { count: number; lastAt: Date | null }
  /** Latest update across viewers' progress on the file's movie or episode. */
  progress: { lastUnfinishedAt: Date | null; lastFinishedAt: Date | null }
  /** Requests on every job for the file's movie or episode, history included. */
  requests: { count: number; lastAt: Date | null }
  episode: EvictionEpisode | null
}

/** Where an episode sits in its series' catalog. */
export interface EvictionEpisode {
  seriesId: string
  seasonNumber: number
  episodeNumber: number
  /** Lowest season above 0 in the series' catalog; specials are season 0. */
  lowestRegularSeasonNumber: number | null
  /** Latest finished progress on the catalog episode right before this one. */
  previousEpisodeLastFinishedAt: Date | null
}
