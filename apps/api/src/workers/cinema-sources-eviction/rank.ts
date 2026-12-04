import type { EvictionFile } from '#/data/cinema/eviction/types.js'
import type { StoredEvictionFactor } from '#/db/schemas/cinema/storage.js'

import {
  DISTINCT_VIEWER_POINTS,
  FADING_BONUS_WINDOW_MS,
  HAND_UPLOAD_POINTS,
  LAST_ACTIVITY_HALF_LIFE_MS,
  LAST_ACTIVITY_POINTS,
  NEXT_UP_POINTS,
  PARTLY_WATCHED_POINTS,
  PILOT_POINTS,
  PLAY_POINTS,
  RECENT_PLAYBACK_WINDOW_MS,
  RECENTLY_ADDED_POINTS,
  REQUEST_POINTS,
} from './constants.js'

const GIB = 1024 ** 3

/** Why a file cannot be evicted right now: deleting it would break something in use. */
export type EvictionHardBlock = 'recently_played' | 'active_job'

/** A file's keep score: higher means keep. */
export interface KeepScore {
  /** Points per GiB: the last activity base plus every factor's value. */
  score: number
  /** What each factor added to the score, leaving out factors that added nothing. */
  factors: StoredEvictionFactor[]
}

/** A file eviction may delete, with its keep score. */
export interface EvictionCandidate {
  file: EvictionFile
  /** Latest of when the file was added and when a link to it was last handed out. */
  lastActivityAt: Date
  sizeBytes: bigint
  keep: KeepScore
}

/** The hard block on the file at now, or null when it may be evicted. */
export function evictionHardBlock(
  file: EvictionFile,
  now: Date,
): EvictionHardBlock | null {
  if (file.hasActiveJob) return 'active_job'
  const lastPlayedAt = file.playback.lastAt
  if (
    lastPlayedAt !== null &&
    now.getTime() - lastPlayedAt.getTime() < RECENT_PLAYBACK_WINDOW_MS
  ) {
    return 'recently_played'
  }
  return null
}

/** Latest of when the file was added and when a link to it was last handed out. */
function lastActivityAt(file: EvictionFile): Date {
  const lastPlayedAt = file.playback.lastAt
  return lastPlayedAt && lastPlayedAt > file.addedAt
    ? lastPlayedAt
    : file.addedAt
}

/**
 * Scores a file: points from its last activity and each factor, divided by its size in GiB,
 * so a big cold file goes before many warm small ones. Later factors append to the list.
 */
export function keepScore(file: EvictionFile, now: Date): KeepScore {
  const ageMs = (at: Date) => Math.max(0, now.getTime() - at.getTime())
  const fading = (points: number, at: Date | null) =>
    at === null
      ? 0
      : points * Math.max(0, 1 - ageMs(at) / FADING_BONUS_WINDOW_MS)

  const ep = file.episode
  const isPilot =
    ep !== null &&
    ep.seasonNumber > 0 &&
    ep.seasonNumber === ep.lowestRegularSeasonNumber &&
    ep.episodeNumber === 1
  const points: [StoredEvictionFactor['kind'], number][] = [
    [
      'partly_watched',
      fading(PARTLY_WATCHED_POINTS, file.progress.lastUnfinishedAt),
    ],
    [
      'next_up',
      fading(NEXT_UP_POINTS, ep?.previousEpisodeLastFinishedAt ?? null),
    ],
    ['recently_added', fading(RECENTLY_ADDED_POINTS, file.addedAt)],
    ['pilot', isPilot ? PILOT_POINTS : 0],
    ['hand_upload', file.downloaded ? 0 : HAND_UPLOAD_POINTS],
    ['plays', file.playback.plays * PLAY_POINTS],
    ['distinct_viewers', file.playback.viewers * DISTINCT_VIEWER_POINTS],
    ['requests', file.requests * REQUEST_POINTS],
  ]

  // At least one byte, so an empty file scores high instead of dividing by zero.
  const sizeGib = Number(file.sizeBytes > 0n ? file.sizeBytes : 1n) / GIB
  const base =
    (LAST_ACTIVITY_POINTS *
      0.5 ** (ageMs(lastActivityAt(file)) / LAST_ACTIVITY_HALF_LIFE_MS)) /
    sizeGib
  const factors = points
    .filter(([, value]) => value > 0)
    .map(([kind, value]) => ({ kind, value: value / sizeGib }))
  return {
    score: factors.reduce((sum, f) => sum + f.value, base),
    factors,
  }
}

/**
 * The files eviction may delete, lowest keep score first. Ties go oldest last activity first,
 * then larger first. Hard-blocked files are left out.
 */
export function rankEvictionCandidates(
  files: EvictionFile[],
  now: Date,
): EvictionCandidate[] {
  return files
    .filter((file) => evictionHardBlock(file, now) === null)
    .map((file) => ({
      file,
      lastActivityAt: lastActivityAt(file),
      sizeBytes: file.sizeBytes,
      keep: keepScore(file, now),
    }))
    .sort(
      (a, b) =>
        a.keep.score - b.keep.score ||
        a.lastActivityAt.getTime() - b.lastActivityAt.getTime() ||
        (a.sizeBytes === b.sizeBytes
          ? 0
          : a.sizeBytes > b.sizeBytes
            ? -1
            : 1) ||
        a.file.mediaFileId.localeCompare(b.file.mediaFileId),
    )
}
