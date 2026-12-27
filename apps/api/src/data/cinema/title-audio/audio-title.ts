import type { AudioTitle } from './types.js'

/** The movie or whole show whose audio language a season, episode or movie uses. */
export function audioTitleOf(
  target:
    | { kind: 'movie'; tmdbMovieId: number }
    | { kind: 'season' | 'episode'; tmdbSeriesId: number },
): AudioTitle {
  return target.kind === 'movie'
    ? { kind: 'movie', tmdbId: target.tmdbMovieId }
    : { kind: 'series', tmdbId: target.tmdbSeriesId }
}

/** The TMDB IDs of the given titles, split by kind. */
export function tmdbIdsByKind(titles: readonly AudioTitle[]): {
  movieIds: number[]
  seriesIds: number[]
} {
  const idsOf = (kind: AudioTitle['kind']) =>
    titles.filter((t) => t.kind === kind).map((t) => t.tmdbId)
  return { movieIds: idsOf('movie'), seriesIds: idsOf('series') }
}
