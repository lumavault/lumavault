// TMDB and stream add-ons can number a series differently. TMDB often lists a long anime as
// one season, while add-ons follow Cinemeta, which splits it into the seasons fans know.
import type { AddonClient, AddonEpisode } from '#/lib/addons/index.js'
import type { TmdbClient, TmdbSeasonSummary } from '#/lib/tmdb/index.js'

import { DAY_MS } from './constants.js'

export interface EpisodeNumber {
  season: number
  episode: number
}

/**
 * The season and episode add-ons use for a TMDB episode. Keeps TMDB's numbers when Cinemeta
 * cannot be reached or does not know the series, since most series agree.
 */
export async function addonEpisodeNumber(
  tmdb: TmdbClient,
  addons: AddonClient,
  series: { tmdbId: number; imdbId: string; seasons: TmdbSeasonSummary[] },
  requested: EpisodeNumber,
): Promise<EpisodeNumber> {
  const episodes = await addons.getSeriesEpisodes(series.imdbId).catch(() => [])
  if (episodes.length === 0) {
    return requested
  }
  const airDate = await tmdbAirDate(tmdb, series.tmdbId, requested).catch(
    () => null,
  )
  return matchEpisode(requested, airDate, series.seasons, episodes)
}

/**
 * Finds the Cinemeta episode for a TMDB one: by air date first (null when TMDB's season has
 * other episodes on the same date), then TMDB's numbers when
 * Cinemeta has them, then by counting episodes from the start of the series.
 */
export function matchEpisode(
  requested: EpisodeNumber,
  airDate: string | null,
  tmdbSeasons: TmdbSeasonSummary[],
  episodes: AddonEpisode[],
): EpisodeNumber {
  const byDate = airDate === null ? null : matchByAirDate(airDate, episodes)
  if (byDate) {
    return byDate
  }
  if (
    episodes.some(
      (e) => e.season === requested.season && e.episode === requested.episode,
    )
  ) {
    return requested
  }
  return matchByPosition(requested, tmdbSeasons, episodes) ?? requested
}

// Cinemeta dates are UTC, so an episode aired late at night in Japan sits a day before TMDB's
// local date. An exact date wins over a neighbouring one, and a date two episodes share
// says nothing.
function matchByAirDate(
  airDate: string,
  episodes: AddonEpisode[],
): EpisodeNumber | null {
  for (const offsets of [[0], [-1, 1]]) {
    const dates = new Set(offsets.map((days) => shiftDate(airDate, days)))
    const found = episodes.filter(
      (e) => e.released !== null && dates.has(e.released),
    )
    if (found.length > 1) {
      return null
    }
    if (found[0]) {
      return numberOf(found[0])
    }
  }
  return null
}

// Counts the episode's place across TMDB's regular seasons, then walks Cinemeta's to it.
// Specials (season 0) are numbered apart in both, so they are never counted.
function matchByPosition(
  requested: EpisodeNumber,
  tmdbSeasons: TmdbSeasonSummary[],
  episodes: AddonEpisode[],
): EpisodeNumber | null {
  if (requested.season < 1) {
    return null
  }
  const before = tmdbSeasons
    .filter((s) => s.seasonNumber >= 1 && s.seasonNumber < requested.season)
    .reduce((sum, s) => sum + s.episodeCount, 0)
  const regular = episodes
    .filter((e) => e.season >= 1)
    .sort((a, b) => a.season - b.season || a.episode - b.episode)
  const found = regular[before + requested.episode - 1]
  return found ? numberOf(found) : null
}

async function tmdbAirDate(
  tmdb: TmdbClient,
  tmdbSeriesId: number,
  requested: EpisodeNumber,
): Promise<string | null> {
  const season = await tmdb.getSeason(tmdbSeriesId, requested.season)
  const episodes = season?.episodes ?? []
  const airDate =
    episodes.find((e) => e.episodeNumber === requested.episode)?.airDate ?? null
  // A season released all at once shares one date, which cannot tell its episodes apart.
  const shared =
    episodes.filter((e) => e.airDate !== null && e.airDate === airDate).length >
    1
  return shared ? null : airDate
}

function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10)
}

function numberOf(episode: AddonEpisode): EpisodeNumber {
  return { season: episode.season, episode: episode.episode }
}
