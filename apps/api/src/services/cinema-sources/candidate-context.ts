// Builds what ranking needs to know about a requested title. Shared by the candidate worker
// and, later, ListCandidates.
import type { DownloadTarget } from '#/data/cinema/download-job/types.js'
import type { CandidateContext } from '#/lib/addons/index.js'
import type { TmdbClient } from '#/lib/tmdb/index.js'

/**
 * The ranking inputs for one title under a preset. Only Play now needs the release year
 * and runtime, for the watchable floor, so other presets skip those TMDB calls.
 */
export async function candidateContextFor(
  tmdb: TmdbClient,
  target: DownloadTarget,
  ranking: Pick<CandidateContext, 'preset' | 'relayFirst'>,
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
