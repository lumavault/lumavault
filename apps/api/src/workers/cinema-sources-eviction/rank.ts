import type { EvictionFile } from '#/data/cinema/eviction/types.js'
import type { StoredEvictionFactor } from '#/db/schemas/cinema/storage.js'

import {
  DISTINCT_VIEWER_POINTS,
  FADING_BONUS_WINDOW_MS,
  FAIR_SHARE_EXPONENT,
  HAND_UPLOAD_POINTS,
  LAST_ACTIVITY_HALF_LIFE_MS,
  LAST_ACTIVITY_POINTS,
  MY_LIST_POINTS,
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

// Everyone who requested a downloaded file pays for it; hand uploads are charged to no one.
function chargedTo(file: EvictionFile): string[] {
  return file.downloaded ? file.requesterIds : []
}

/**
 * How far over their fair share each person is, as charge divided by share, for people over it.
 * A file's size is split evenly among the people it is charged to, and a fair share is the size
 * of every stored file divided by the number of people charged anything, so it needs no cap.
 */
export function fairShareOverages(files: EvictionFile[]): Map<string, number> {
  const charges = new Map<string, number>()
  let usage = 0
  for (const file of files) {
    const size = Number(file.sizeBytes)
    usage += size
    const people = chargedTo(file)
    for (const userId of people) {
      charges.set(userId, (charges.get(userId) ?? 0) + size / people.length)
    }
  }
  const share = usage / charges.size
  const overages = new Map<string, number>()
  for (const [userId, charge] of charges) {
    if (charge > share) {
      overages.set(userId, charge / share)
    }
  }
  return overages
}

/**
 * What the fair share multiplies a file's score by: each person it is charged to contributes
 * share / charge to the configured power, or 1 when under their share, and the file takes the
 * average, since each holds an equal part of it.
 */
function fairShareMultiplier(
  file: EvictionFile,
  overages: Map<string, number>,
): number {
  const people = chargedTo(file)
  if (people.length === 0) {
    return 1
  }
  const total = people.reduce(
    (sum, userId) => sum + (overages.get(userId) ?? 1) ** -FAIR_SHARE_EXPONENT,
    0,
  )
  return total / people.length
}

// The file's part of its title's My List points, by its share of the title's stored bytes.
function myListPoints(file: EvictionFile): number {
  const { savers, titleSizeBytes } = file.myList
  if (savers === 0 || titleSizeBytes <= 0n) return 0
  return (
    (savers * MY_LIST_POINTS * Number(file.sizeBytes)) / Number(titleSizeBytes)
  )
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
 * so a big cold file goes before many warm small ones. The fair share then scales the total
 * down for files charged to people over their share, recorded as a negative factor.
 */
export function keepScore(
  file: EvictionFile,
  now: Date,
  overages: Map<string, number> = new Map(),
): KeepScore {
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
    ['my_list', myListPoints(file)],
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
  const total = factors.reduce((sum, f) => sum + f.value, base)
  const multiplier = fairShareMultiplier(file, overages)
  if (multiplier < 1) {
    factors.push({ kind: 'fair_share', value: total * (multiplier - 1) })
  }
  return { score: total * multiplier, factors }
}

/**
 * The files eviction may delete, lowest keep score first. Ties go oldest last activity first,
 * then larger first. Hard-blocked files are left out, but still count toward charges and usage.
 */
export function rankEvictionCandidates(
  files: EvictionFile[],
  now: Date,
): EvictionCandidate[] {
  const overages = fairShareOverages(files)
  return files
    .filter((file) => evictionHardBlock(file, now) === null)
    .map((file) => ({
      file,
      lastActivityAt: lastActivityAt(file),
      sizeBytes: file.sizeBytes,
      keep: keepScore(file, now, overages),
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
