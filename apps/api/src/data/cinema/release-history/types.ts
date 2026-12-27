import type {
  cinemaReleaseHistory,
  cinemaReleaseHistoryStatus,
} from '#/db/schemas/cinema/release-history.js'
import type { AddonPackScope, AddonReleaseType } from '#/lib/addons/types.js'

/** A row in cinema.release_history. */
export type ReleaseHistoryRow = typeof cinemaReleaseHistory.$inferSelect

export type ReleaseHistoryStatusValue =
  (typeof cinemaReleaseHistoryStatus.enumValues)[number]

/**
 * Target key for writing a release history row. seasonNumber is null for multi-season
 * series packs so the row applies to every season of the show.
 */
export type ReleaseHistoryTarget =
  | { kind: 'movie'; tmdbMovieId: number }
  | { kind: 'series'; tmdbSeriesId: number; seasonNumber: number | null }

/** Target key for reading release history applicable to a movie or episode season. */
export type ReleaseHistoryLookupTarget =
  | { kind: 'movie'; tmdbMovieId: number }
  | { kind: 'series'; tmdbSeriesId: number; seasonNumber: number }

/** Optional source, layout, and quality details recorded alongside an info hash. */
export interface ReleaseHistoryMetadata {
  sourceId?: string | null
  trackers?: string[]
  packScope?: AddonPackScope | null
  matchedPreset?: ReleaseHistoryRow['matchedPreset']
  videoCodec?: string | null
  container?: string | null
  releaseType?: AddonReleaseType | null
  releaseGroup?: string | null
  bingeGroup?: string | null
}

/** Input for recording a successful torrent download. */
export interface RecordReleaseSuccessInput extends ReleaseHistoryMetadata {
  target: ReleaseHistoryTarget
  infoHash: string
  /** Stalls observed during this winning attempt. */
  stallCount?: number
  now?: Date
}

/** Input for recording a failed torrent download or lost race candidate. */
export interface RecordReleaseFailureInput extends ReleaseHistoryMetadata {
  target: ReleaseHistoryTarget
  infoHash: string
  now?: Date
}

/** Input for recording the audio languages a torrent lacks. */
export interface RecordReleaseMissingAudioInput {
  target: ReleaseHistoryTarget
  infoHash: string
  languages: string[]
}
