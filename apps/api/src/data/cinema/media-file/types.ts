import type { DownloadTarget } from '#/data/cinema/download-job/types.js'
import type { ObjectLayout } from '#/data/cinema/object-layout/types.js'
import type { TitleAudioRow } from '#/data/cinema/title-audio/types.js'
import type {
  cinemaAudioTracks,
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaSubtitleTracks,
  CopyKind,
} from '#/db/schemas/cinema.js'

/** A media file row in cinema.media_files. */
export type MediaFileRow = typeof cinemaMediaFiles.$inferSelect

export type MediaFileKindValue = MediaFileRow['kind']

/** A quality copy kind, as failed_copy_kinds stores it. */
export type CopyKindValue = CopyKind
export type MediaContainerValue = MediaFileRow['container']

/** Probed quality of a downloaded copy. Hand uploads have none. */
export type MediaFileQuality = {
  [K in 'height' | 'videoCodec' | 'durationMs' | 'matchedPreset']: NonNullable<
    MediaFileRow[K]
  >
}

/** A stored copy's preset and runtime, both null when it was never probed. */
export type StoredCopyQuality = Pick<
  MediaFileRow,
  'matchedPreset' | 'durationMs'
>

/**
 * What it takes to record a newly uploaded original media file. Downloaded copies carry their
 * quality and conversion rule version, and a swapped-in copy keeps the added time of the one it
 * replaces.
 */
export type NewMediaFile = Pick<
  typeof cinemaMediaFiles.$inferInsert,
  | 'objectId'
  | 'filename'
  | 'container'
  | 'addedAt'
  | 'conversionRuleVersion'
  | 'backfillState'
  | 'backfillReason'
  | 'pendingCopyKinds'
  | 'pendingCopiesUntil'
> & { quality?: MediaFileQuality }

/** queued, failed, or done; null for a file the backfill has not queued. */
export type BackfillStateValue = NonNullable<MediaFileRow['backfillState']>

/** Which sweep queued the file: old_rule or missing_copies. */
export type BackfillReasonValue = NonNullable<MediaFileRow['backfillReason']>

/** Match filter for listing library media files. */
export type MediaFileFilterMode = 'all' | 'unmatched' | 'matched' | 'movies'

/** A media file joined with its object claim size and optional movie or episode match. */
export interface MediaFileDetails {
  file: MediaFileRow
  sizeBytes: bigint
  movie: typeof cinemaMovies.$inferSelect | null
  moviePosterObjectId: string | null
  episode: typeof cinemaEpisodes.$inferSelect | null
  series: typeof cinemaSeries.$inferSelect | null
}

/** Catalog movie or episode target to link a media file to. */
export type MediaFileMatchTarget =
  { kind: 'movie'; movieId: string } | { kind: 'episode'; episodeId: string }

/** One original file to move from the episode it is on to another episode. */
export interface MediaFileEpisodeMove {
  mediaFileId: string
  fromEpisodeId: string
  toEpisodeId: string
}

/** An episode with its original file, if any, as the re-file pass reads a season. */
export interface RefileEpisodeRow {
  episode: {
    id: string
    seriesId: string
    seasonNumber: number
    episodeNumber: number
    title: string
  }
  series: { title: string }
  file: { id: string; filename: string } | null
  /** A download job made the file. */
  fromJob: boolean
  /** An episode of the same season has a queued or downloading job. */
  seasonBusy: boolean
}

/** Outcome of linking a media file to a movie or episode inside a transaction. */
export type LinkMediaFileResult =
  | { status: 'not_found' }
  | { status: 'already_matched' }
  | { status: 'target_occupied' }
  | {
      status: 'linked'
      file: MediaFileRow
      /** The original file this link removed from the target, or null when none. */
      replacedFileId: string | null
      /** Every object the removed file owned, for the caller to release. */
      replacedObjectIds: string[]
    }

/** Identifies either a movie or an episode target for a media file lookup. */
export type MediaFileTarget =
  { kind: 'movie'; id: string } | { kind: 'episode'; id: string }

/** An original media file whose MP4 or a video variant still has an active claim. */
export interface PlayableOriginalFile {
  file: MediaFileRow
}

/** Result of looking up a movie or episode and its active original media file. */
export type PlayableOriginalLookup =
  | { status: 'missing_target' }
  | { status: 'no_file' }
  | { status: 'ok'; source: PlayableOriginalFile }

/** A preset a stored copy can match, best first. */
export type QualityPresetValue = NonNullable<MediaFileRow['matchedPreset']>

/** Which files the upgrade worker may search in one pass. */
export interface UpgradableMediaFileFilter {
  upgradePreset: QualityPresetValue
  /** Files below the upgrade preset count when added after this. */
  addedAfter: Date
  /** Any file counts when it was added, or its title's audio language was set, after this. */
  audioAfter: Date
  checkedBefore: Date
}

/** A downloaded file the upgrade worker may search, with the title its job fetches. */
export interface UpgradableMediaFile {
  mediaFileId: string
  matchedPreset: QualityPresetValue
  durationMs: bigint
  addedAt: Date
  upgradeCheckedAt: Date | null
  /** The title's saved main audio language and when it was set, or null when it has none. */
  mainAudio: Pick<TitleAudioRow, 'language' | 'setAt'> | null
  originalLanguage: string | null
  target: DownloadTarget
  /** The movie title, or the series title for an episode. */
  title: string
  /** The episode name for an episode, null for a movie. */
  episodeTitle: string | null
}

/** A matched downloaded file a sweep may fetch again, with what its re-download needs. */
export interface RedownloadableMediaFile {
  mediaFileId: string
  /** The stored copy's preset, null when it was never probed. */
  matchedPreset: QualityPresetValue | null
  /** The stored copy's runtime, null when it was never probed. */
  durationMs: bigint | null
  target: DownloadTarget
  /** The movie title, or the series title for an episode. */
  title: string
  /** The episode name for an episode, null for a movie. */
  episodeTitle: string | null
}

/**
 * A stored video variant's size, 0 once its claim is released, and its layout facts, null when
 * its layout is not saved yet.
 */
export interface CopyPlanVariant {
  objectId: string
  sizeBytes: bigint
  layout: Pick<
    ObjectLayout,
    'codec' | 'width' | 'height' | 'videoRange' | 'sizeBytes'
  > | null
}

/** The copies a media file still waits for and its runtime, to estimate their size. */
export type PendingCopies = Pick<
  MediaFileRow,
  'durationMs' | 'pendingCopyKinds'
>

/**
 * A media file with what the copy rule reads: its video variants oldest first, so the original
 * comes first, and the copy kinds that failed for it. Movie, or episode and series, name it.
 */
export interface CopyPlanMediaFile {
  id: string
  durationMs: bigint | null
  failedCopyKinds: CopyKindValue[]
  movie: { title: string; releaseYear: number | null } | null
  episode: { seasonNumber: number; episodeNumber: number } | null
  series: { title: string } | null
  variants: CopyPlanVariant[]
}

/**
 * One object a media file owns. At most one of variant, audio and subtitle is set, and none for
 * the whole MP4. An AAC fallback carries the audio track it stands in for.
 */
export interface StoredMediaFileObject {
  /** Null once released, as after a delete that stopped half way. */
  sizeBytes: bigint | null
  variant: { id: string } | null
  audio: Pick<
    typeof cinemaAudioTracks.$inferSelect,
    'id' | 'language' | 'label' | 'codec' | 'channels'
  > | null
  isAacFallback: boolean
  subtitle: Pick<
    typeof cinemaSubtitleTracks.$inferSelect,
    'id' | 'language' | 'label' | 'isForced'
  > | null
  /** Null until the object's layout is saved, and for objects that get none. */
  layout: Pick<ObjectLayout, 'codec' | 'width' | 'height'> | null
}
