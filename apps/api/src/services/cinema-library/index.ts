// Adds catalog titles to the shared Cinema library from TMDB. Used by manual matching and by
// finished download jobs, so both upsert movies, series, and episodes the same way.
import { Code, ConnectError } from '@connectrpc/connect'
import { upsertEpisode } from '#/data/cinema/episode/upsert-episode.js'
import type { MediaFileMatchTarget } from '#/data/cinema/media-file/types.js'
import { upsertMovie } from '#/data/cinema/movie/upsert-movie.js'
import { upsertSeries } from '#/data/cinema/series/upsert-series.js'
import type { DbOrTx } from '#/db/index.js'
import {
  createTmdbClient,
  type TmdbClient,
  type TmdbEpisodeDetails,
  type TmdbMovieDetails,
  type TmdbSeriesDetails,
} from '#/lib/tmdb/index.js'
import {
  withCatalogErrors,
  type CatalogMatchTarget,
} from '#/routers/cinema/convert.js'
import type { ModuleContext } from '#/server/modules.js'

/** TMDB details for a movie or episode, fetched before a transaction writes them. */
export type FetchedCatalogTarget =
  | { kind: 'movie'; movie: TmdbMovieDetails }
  | {
      kind: 'episode'
      series: TmdbSeriesDetails
      seasonNumber: number
      episode: TmdbEpisodeDetails
    }

/** The context's TMDB client, or one built from config when tests did not inject one. */
export function resolveTmdb(
  ctx: Pick<ModuleContext, 'tmdb' | 'config'>,
): TmdbClient {
  return ctx.tmdb ?? createTmdbClient({ apiKey: ctx.config.tmdbApiKey })
}

/** Fetches a movie or episode from TMDB, failing with NotFound when TMDB has no such title. */
export async function fetchCatalogTarget(
  tmdb: TmdbClient,
  target: CatalogMatchTarget,
): Promise<FetchedCatalogTarget> {
  if (target.kind === 'movie') {
    const movie = await withCatalogErrors(() =>
      tmdb.getMovie(target.tmdbMovieId),
    )
    if (!movie) {
      throw new ConnectError('catalog movie not found', Code.NotFound)
    }
    return { kind: 'movie', movie }
  }

  const [series, season] = await withCatalogErrors(() =>
    Promise.all([
      tmdb.getSeries(target.tmdbSeriesId),
      tmdb.getSeason(target.tmdbSeriesId, target.seasonNumber),
    ]),
  )
  if (!series) {
    throw new ConnectError('catalog series not found', Code.NotFound)
  }
  if (!season) {
    throw new ConnectError('catalog season not found', Code.NotFound)
  }
  const episode = season.episodes.find(
    (ep) => ep.episodeNumber === target.episodeNumber,
  )
  if (!episode) {
    throw new ConnectError('catalog episode not found', Code.NotFound)
  }
  return {
    kind: 'episode',
    series,
    seasonNumber: season.seasonNumber,
    episode,
  }
}

/** How jobs and evictions name an episode, such as Severance S01E02. */
export function episodeDisplayTitle(
  seriesTitle: string,
  seasonNumber: number,
  episodeNumber: number,
): string {
  const pad2 = (n: number) => String(n).padStart(2, '0')
  return `${seriesTitle} S${pad2(seasonNumber)}E${pad2(episodeNumber)}`
}

/** Adds or refreshes the fetched movie, or series and episode, and returns its library row. */
export async function upsertCatalogTarget(
  tx: DbOrTx,
  fetched: FetchedCatalogTarget,
): Promise<MediaFileMatchTarget> {
  if (fetched.kind === 'movie') {
    const movie = await upsertMovie(tx, fetched.movie)
    return { kind: 'movie', movieId: movie.id }
  }
  const series = await upsertSeries(tx, fetched.series)
  const episode = await upsertEpisode(tx, {
    seriesId: series.id,
    tmdbId: fetched.episode.tmdbId,
    seasonNumber: fetched.seasonNumber,
    episodeNumber: fetched.episode.episodeNumber,
    title: fetched.episode.title,
    overview: fetched.episode.overview,
    runtimeMinutes: fetched.episode.runtimeMinutes,
    airDate: fetched.episode.airDate,
    stillPath: fetched.episode.stillPath,
  })
  return { kind: 'episode', episodeId: episode.id }
}

export { removeMediaFile } from './remove-media-file.js'
export { getOriginalLanguage } from './original-language.js'
export {
  copyEstimateBytes,
  getCopiesInFlightBytes,
  listMediaFilesWantingCopies,
  planCopies,
  qualityTier,
  type PlannedCopy,
  type ProbedVideo,
  type QualityTier,
} from './copy-plan.js'
export { TIERS } from './constants.js'
export { getCopyStats, type CopyStats } from './copy-stats.js'
