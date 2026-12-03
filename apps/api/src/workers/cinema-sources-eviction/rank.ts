import type { EvictionFile } from '#/data/cinema/eviction/types.js'

import {
  NEXT_UP_WINDOW_MS,
  PARTLY_WATCHED_WINDOW_MS,
  RECENT_PLAYBACK_WINDOW_MS,
  RECENTLY_ADDED_WINDOW_MS,
} from './constants.js'

/** Why a file must not be evicted. */
export type EvictionProtection =
  | 'hand_upload'
  | 'active_job'
  | 'recently_played'
  | 'partly_watched'
  | 'next_up'
  | 'pilot'
  | 'recently_added'

/** A file safe to evict, with what evicting it frees. */
export interface EvictionCandidate {
  file: EvictionFile
  /** Latest of when the file was added and when a link to it was last handed out. */
  lastActivityAt: Date
  sizeBytes: bigint
}

/** The first rule that protects the file at now, or null when it may be evicted. */
export function evictionProtection(
  file: EvictionFile,
  now: Date,
): EvictionProtection | null {
  const within = (at: Date | null, windowMs: number) =>
    at !== null && now.getTime() - at.getTime() < windowMs
  if (!file.downloaded) return 'hand_upload'
  if (file.hasActiveJob) return 'active_job'
  if (within(file.playback.lastAt, RECENT_PLAYBACK_WINDOW_MS)) {
    return 'recently_played'
  }
  if (within(file.progress.lastUnfinishedAt, PARTLY_WATCHED_WINDOW_MS)) {
    return 'partly_watched'
  }
  const ep = file.episode
  if (ep && within(ep.previousEpisodeLastFinishedAt, NEXT_UP_WINDOW_MS)) {
    return 'next_up'
  }
  if (
    ep &&
    ep.seasonNumber > 0 &&
    ep.seasonNumber === ep.lowestRegularSeasonNumber &&
    ep.episodeNumber === 1
  ) {
    return 'pilot'
  }
  if (within(file.addedAt, RECENTLY_ADDED_WINDOW_MS)) return 'recently_added'
  return null
}

/**
 * The files eviction may delete, coldest first: oldest last activity, then larger first.
 * This is the one place the cold rule lives, so later rules replace only this function.
 */
export function rankEvictionCandidates(
  files: EvictionFile[],
  now: Date,
): EvictionCandidate[] {
  return files
    .filter((file) => evictionProtection(file, now) === null)
    .map((file) => ({
      file,
      lastActivityAt:
        file.playback.lastAt && file.playback.lastAt > file.addedAt
          ? file.playback.lastAt
          : file.addedAt,
      sizeBytes: file.sizeBytes,
    }))
    .sort(
      (a, b) =>
        a.lastActivityAt.getTime() - b.lastActivityAt.getTime() ||
        (a.sizeBytes === b.sizeBytes
          ? 0
          : a.sizeBytes > b.sizeBytes
            ? -1
            : 1) ||
        a.file.mediaFileId.localeCompare(b.file.mediaFileId),
    )
}
