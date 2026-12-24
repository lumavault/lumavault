// Builds what ranking needs to know about a requested title. Shared by the candidate worker,
// upgrade worker, and ListCandidates.
import type {
  DownloadJobKindValue,
  DownloadJobRow,
  DownloadTarget,
  RequestModeValue,
} from '#/data/cinema/download-job/types.js'
import { getMediaFileQualityByTarget } from '#/data/cinema/media-file/get-media-file-quality.js'
import type { QualitySettingsRow } from '#/data/cinema/quality-settings/types.js'
import {
  getReleaseHistoryForTarget,
  getShowPreferredLayout,
} from '#/data/cinema/release-history/get-release-history.js'
import type {
  ReleaseHistoryLookupTarget,
  ReleaseHistoryRow,
} from '#/data/cinema/release-history/types.js'
import type { DbOrTx } from '#/db/index.js'
import type { CandidateContext } from '#/lib/addons/index.js'
import type {
  ShowLayoutEntry,
  ShowLayoutPreference,
} from '#/lib/addons/types.js'
import type { TmdbClient } from '#/lib/tmdb/index.js'

import { presetForMode } from './quality-settings.js'

type RankingRules = Pick<CandidateContext, 'preset'>

/** The ranking rules a job in the given mode is ranked by under the current settings. */
export function rankingRulesFor(
  mode: RequestModeValue,
  settings: QualitySettingsRow,
): RankingRules {
  return { preset: presetForMode(mode, settings) }
}

/** A class of job that ranking has its own rules for: a kind and, for a request, a mode. */
export interface JobClass {
  kind: DownloadJobKindValue
  mode: RequestModeValue
}

interface ClassRankingRules extends RankingRules {
  /** The stored copy's runtime, which sizes are judged by. Null to keep the TMDB runtime. */
  runtimeMinutes: number | null
}

/**
 * The ranking rules a job of the given class gets for a title, under the current settings and
 * the copy stored now. A request ranks by its mode's preset. An upgrade ranks by the upgrade
 * preset. A re-download ranks by the stored copy's preset, or the upgrade preset when no probed
 * copy is stored. Those two judge sizes by the stored copy's runtime. The checks they run
 * against the stored copy after ranking are not part of these rules.
 */
export async function rankingRulesForClass(
  db: DbOrTx,
  jobClass: JobClass,
  target: DownloadTarget,
  settings: QualitySettingsRow,
): Promise<ClassRankingRules> {
  if (jobClass.kind === 'request') {
    return { ...rankingRulesFor(jobClass.mode, settings), runtimeMinutes: null }
  }
  const stored = await getMediaFileQualityByTarget(db, target)
  return {
    preset:
      jobClass.kind === 'upgrade'
        ? settings.upgradePreset
        : (stored?.matchedPreset ?? settings.upgradePreset),
    runtimeMinutes:
      stored?.durationMs == null ? null : Number(stored.durationMs) / 60_000,
  }
}

type AudioChoice = Pick<DownloadJobRow, 'audioLanguage' | 'whenAudioMissing'>

/**
 * The ranking inputs for one title under a preset. Loads release history for the target and
 * (for series episodes) the show's preferred layout across seasons. Only Play now needs the
 * release year and runtime, for the watchable floor, so other presets skip those TMDB calls.
 * Without a job's audio choice, ranking prefers the original language and falls back to English.
 */
export async function candidateContextFor(
  db: DbOrTx,
  tmdb: TmdbClient,
  target: DownloadTarget,
  ranking: RankingRules,
  audio?: AudioChoice,
): Promise<CandidateContext> {
  const historyTarget: ReleaseHistoryLookupTarget =
    target.kind === 'movie'
      ? { kind: 'movie', tmdbMovieId: target.tmdbMovieId }
      : {
          kind: 'series',
          tmdbSeriesId: target.tmdbSeriesId,
          seasonNumber: target.seasonNumber,
        }
  const [originalLanguage, details, historyRows, showLayoutRows] =
    await Promise.all([
      originalLanguageOf(tmdb, target),
      ranking.preset === 'play_now' ? releaseDetailsOf(tmdb, target) : null,
      getReleaseHistoryForTarget(db, historyTarget),
      target.kind === 'episode'
        ? getShowPreferredLayout(db, target.tmdbSeriesId)
        : null,
    ])
  const { preferredInfoHashes, badInfoHashes } =
    partitionInfoHashes(historyRows)
  const lackedAudio = lackedAudioByHash(historyRows)
  const preferredLayout = showLayoutRows
    ? buildShowLayoutPreference(showLayoutRows)
    : null
  return {
    ...ranking,
    originalLanguage,
    audioLanguage: audio?.audioLanguage ?? originalLanguage,
    stopWhenAudioMissing: audio?.whenAudioMissing === 'stop',
    releaseYear: details?.releaseYear ?? null,
    runtimeMinutes: details?.runtimeMinutes ?? null,
    preferredInfoHashes,
    badInfoHashes,
    lackedAudio,
    preferredLayout,
    preferSeasonPacks: target.kind === 'episode',
    bothLanguagesFirst: target.kind === 'episode',
  }
}

// Rows arrive most recently used first, so the newest status wins if a hash appears in both
// a season-specific row and a multi-season pack row.
function partitionInfoHashes(rows: ReleaseHistoryRow[]): {
  preferredInfoHashes: Set<string>
  badInfoHashes: Set<string>
} {
  const preferredInfoHashes = new Set<string>()
  const badInfoHashes = new Set<string>()
  for (const row of rows) {
    const hash = row.infoHash.toLowerCase()
    if (
      row.status === null ||
      preferredInfoHashes.has(hash) ||
      badInfoHashes.has(hash)
    ) {
      continue
    }
    if (row.status === 'good') {
      preferredInfoHashes.add(hash)
    } else {
      badInfoHashes.add(hash)
    }
  }
  return { preferredInfoHashes, badInfoHashes }
}

// A hash can have both a season row and a multi-season pack row, so their languages are joined.
function lackedAudioByHash(
  rows: ReleaseHistoryRow[],
): Map<string, Set<string>> {
  const lacked = new Map<string, Set<string>>()
  for (const { infoHash, missingAudio } of rows) {
    if (missingAudio.length > 0) {
      const hash = infoHash.toLowerCase()
      lacked.set(hash, new Set([...(lacked.get(hash) ?? []), ...missingAudio]))
    }
  }
  return lacked
}

function buildShowLayoutPreference(
  rows: ReleaseHistoryRow[],
): ShowLayoutPreference | null {
  const releaseGroups = new Set<string>()
  const bingeGroups = new Set<string>()
  const layouts: ShowLayoutEntry[] = []
  const seenLayouts = new Set<string>()

  for (const row of rows) {
    if (row.releaseGroup) {
      releaseGroups.add(row.releaseGroup.toLowerCase())
    }
    if (row.bingeGroup) {
      bingeGroups.add(row.bingeGroup)
    }
    if (
      row.releaseType !== null ||
      row.videoCodec !== null ||
      row.container !== null
    ) {
      const key = `${row.releaseType ?? ''}|${row.videoCodec ?? ''}|${row.container ?? ''}`
      if (!seenLayouts.has(key)) {
        seenLayouts.add(key)
        layouts.push({
          releaseType: row.releaseType,
          videoCodec: row.videoCodec,
          container: row.container,
        })
      }
    }
  }

  if (
    releaseGroups.size === 0 &&
    bingeGroups.size === 0 &&
    layouts.length === 0
  ) {
    return null
  }
  return { releaseGroups, bingeGroups, layouts }
}

// A movie's release year and runtime, or an episode's air year and runtime.
async function releaseDetailsOf(
  tmdb: TmdbClient,
  target: DownloadTarget,
): Promise<{ releaseYear: number | null; runtimeMinutes: number | null }> {
  if (target.kind === 'movie') {
    const movie = await tmdb.getMovie(target.tmdbMovieId)
    return {
      releaseYear: movie?.releaseYear ?? null,
      runtimeMinutes: movie?.runtimeMinutes ?? null,
    }
  }
  const season = await tmdb.getSeason(target.tmdbSeriesId, target.seasonNumber)
  const episode = season?.episodes.find(
    (e) => e.episodeNumber === target.episodeNumber,
  )
  return {
    releaseYear: episode?.airDate ? Number(episode.airDate.slice(0, 4)) : null,
    runtimeMinutes: episode?.runtimeMinutes ?? null,
  }
}

function originalLanguageOf(
  tmdb: TmdbClient,
  target: DownloadTarget,
): Promise<string | null> {
  return target.kind === 'movie'
    ? tmdb.getMovieOriginalLanguage(target.tmdbMovieId)
    : tmdb.getSeriesOriginalLanguage(target.tmdbSeriesId)
}
