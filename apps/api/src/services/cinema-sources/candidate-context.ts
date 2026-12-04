// Builds what ranking needs to know about a requested title. Shared by the candidate worker
// and ListCandidates.
import type {
  DownloadTarget,
  RequestModeValue,
} from '#/data/cinema/download-job/types.js'
import type { QualitySettingsRow } from '#/data/cinema/quality-settings/types.js'
import type { CandidateContext } from '#/lib/addons/index.js'
import type { TmdbClient } from '#/lib/tmdb/index.js'

import { presetForMode } from './quality-settings.js'

type RankingRules = Pick<CandidateContext, 'preset' | 'relayFirst'>

/** The ranking rules a job in the given mode is ranked by under the current settings. */
export function rankingRulesFor(
  mode: RequestModeValue,
  settings: QualitySettingsRow,
): RankingRules {
  return {
    preset: presetForMode(mode, settings),
    // Wait for quality watches from the relay, so it prefers candidates the relay can serve.
    relayFirst: mode === 'wait_for_quality',
  }
}

/**
 * The ranking inputs for one title under a preset. Only Play now needs the release year
 * and runtime, for the watchable floor, so other presets skip those TMDB calls.
 */
export async function candidateContextFor(
  tmdb: TmdbClient,
  target: DownloadTarget,
  ranking: RankingRules,
): Promise<CandidateContext> {
  const [originalLanguage, details] = await Promise.all([
    originalLanguageOf(tmdb, target),
    ranking.preset === 'play_now' ? releaseDetailsOf(tmdb, target) : null,
  ])
  return {
    ...ranking,
    originalLanguage,
    releaseYear: details?.releaseYear ?? null,
    runtimeMinutes: details?.runtimeMinutes ?? null,
  }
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
