import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  CinemaService,
  type GetTitleResponseSchema,
  type TitleState,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getTitleCredits } from '#/data/cinema/credit/get-credit.js'
import { getLibraryEpisodesBySeriesId } from '#/data/cinema/episode/get-episode.js'
import { getTitleGenres } from '#/data/cinema/genre/get-title-genre.js'
import {
  getLibraryMovieById,
  getLibraryMovieByTmdbId,
} from '#/data/cinema/movie/get-movie-page.js'
import {
  getMyAutoQueuedEpisodes,
  getMyLatestRequestedJobs,
  isMyMovieAutoQueued,
} from '#/data/cinema/request/get-request.js'
import {
  getLibrarySeriesById,
  getLibrarySeriesByTmdbId,
} from '#/data/cinema/series/get-series-page.js'
import { getSimilarTitles } from '#/data/cinema/similar-title/get-similar-title.js'
import { recordUncheckedTitles } from '#/data/cinema/title-availability/create-title-availability.js'
import type { TitleRef } from '#/data/cinema/title.js'
import { getTitleTrailers } from '#/data/cinema/trailer/get-trailer.js'
import type { DbOrTx } from '#/db/index.js'
import { parseInput, requiredUuidSchema } from '#/lib/validation.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import {
  fetchTitleDetails,
  getOutsideTitle,
  keepAvailableSimilar,
} from '#/services/cinema-titles/index.js'

import { createCatalogImageUrlSigner } from './catalog-images.js'
import {
  catalogSeasonSummariesToWire,
  createArtUrlSigner,
  movieToWire,
  requireCinemaAccess,
  withCatalogErrors,
} from './convert.js'
import {
  outsideTitleToWire,
  seriesStateOf,
  seriesToWire,
  titleDetailsToWire,
  titleLookupFromWire,
  titleStateOf,
  type TitleDetails,
  type TitleLookup,
} from './title-page-convert.js'

const movieIdSchema = requiredUuidSchema('movie_id')
const seriesIdSchema = requiredUuidSchema('series_id')

async function getTitleDetails(
  db: DbOrTx,
  title: TitleRef,
): Promise<TitleDetails> {
  const [genres, credits, trailers, similar] = await Promise.all([
    getTitleGenres(db, title),
    getTitleCredits(db, title),
    getTitleTrailers(db, title),
    getSimilarTitles(db, title),
  ])
  return {
    genres,
    credits,
    trailers,
    similar: await keepAvailableSimilar(
      db,
      similar,
      (s) => s.libraryId === null,
    ),
  }
}

type GetTitleResponse = MessageInitShape<typeof GetTitleResponseSchema>

// Serves GetTitle for a library movie, playable or evicted, with the viewer's request state, or
// null when the library has no such movie.
async function getMovieTitle(
  ctx: ModuleContext,
  lookup: TitleLookup,
  userId: string,
): Promise<GetTitleResponse | null> {
  const movie =
    lookup.by === 'id'
      ? await getLibraryMovieById(ctx.db, lookup.id, userId)
      : await getLibraryMovieByTmdbId(ctx.db, lookup.tmdbId, userId)
  if (!movie) {
    return null
  }
  const playable = movie.addedAt !== null
  const [jobs, autoQueued, details] = await Promise.all([
    playable
      ? []
      : getMyLatestRequestedJobs(ctx.db, userId, [
          { kind: 'movie', tmdbMovieId: movie.tmdbId },
        ]),
    isMyMovieAutoQueued(ctx.db, userId, movie.tmdbId),
    getTitleDetails(ctx.db, { kind: 'movie', id: movie.id }),
  ])
  const artUrl = createArtUrlSigner(ctx)
  return {
    kind: CatalogKind.MOVIE,
    tmdbId: movie.tmdbId,
    state: titleStateOf(playable, jobs[0]),
    title: {
      case: 'movie',
      value: {
        ...movieToWire(movie, artUrl),
        autoQueued: autoQueued && !movie.progress?.finished,
      },
    },
    ...titleDetailsToWire(details, artUrl, createCatalogImageUrlSigner(ctx)),
  }
}

// Serves GetTitle for a library series with every stored episode and each one's state, or null
// when the library has no such series with an episode.
async function getSeriesTitle(
  ctx: ModuleContext,
  lookup: TitleLookup,
  userId: string,
): Promise<GetTitleResponse | null> {
  const series =
    lookup.by === 'id'
      ? await getLibrarySeriesById(ctx.db, lookup.id, userId)
      : await getLibrarySeriesByTmdbId(ctx.db, lookup.tmdbId, userId)
  if (!series) {
    return null
  }
  const episodes = await getLibraryEpisodesBySeriesId(ctx.db, series.id, userId)
  if (episodes.length === 0) {
    return null
  }
  // A playable episode is playable whatever its jobs say, so only the rest need a lookup.
  const missing = episodes.filter((ep) => ep.addedAt === null)
  const [jobs, autoQueued, details, tmdb] = await Promise.all([
    getMyLatestRequestedJobs(
      ctx.db,
      userId,
      missing.map((ep) => ({
        kind: 'episode' as const,
        tmdbSeriesId: series.tmdbId,
        seasonNumber: ep.seasonNumber,
        episodeNumber: ep.episodeNumber,
      })),
    ),
    getMyAutoQueuedEpisodes(ctx.db, userId, series.tmdbId),
    getTitleDetails(ctx.db, { kind: 'series', id: series.id }),
    // Only the season list comes from TMDB; stored episodes list without it.
    fetchTitleDetails(ctx, 'series', series.tmdbId),
  ])
  const episodeKey = (e: {
    seasonNumber: number | null
    episodeNumber: number | null
  }) => `${e.seasonNumber}:${e.episodeNumber}`
  const jobByEpisode = new Map(jobs.map((job) => [episodeKey(job), job]))
  const states = new Map<string, TitleState>(
    episodes.map((ep) => [
      ep.id,
      titleStateOf(ep.addedAt !== null, jobByEpisode.get(episodeKey(ep))),
    ]),
  )
  const autoKeys = new Set(autoQueued.map(episodeKey))
  const autoQueuedIds = new Set(
    episodes
      .filter((ep) => autoKeys.has(episodeKey(ep)) && !ep.progress?.finished)
      .map((ep) => ep.id),
  )
  const artUrl = createArtUrlSigner(ctx)
  return {
    kind: CatalogKind.SERIES,
    tmdbId: series.tmdbId,
    state: seriesStateOf(episodes, states),
    title: {
      case: 'series',
      value: seriesToWire(series, episodes, artUrl, states, autoQueuedIds),
    },
    ...titleDetailsToWire(details, artUrl, createCatalogImageUrlSigner(ctx)),
    seasons: catalogSeasonSummariesToWire(tmdb?.seasons ?? []),
  }
}

export const module: ApiModule = {
  name: 'cinema-title-page',
  rpc(router, ctx) {
    const artUrl = createArtUrlSigner(ctx)
    const imageUrl = createCatalogImageUrlSigner(ctx)

    router.rpc(CinemaService.method.getMovie, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const movieId = parseInput(movieIdSchema, req.movieId)
      const movie = await getLibraryMovieById(ctx.db, movieId, viewer.userId)
      if (!movie) {
        throw new ConnectError('movie not found', Code.NotFound)
      }
      const details = await getTitleDetails(ctx.db, {
        kind: 'movie',
        id: movie.id,
      })
      return {
        movie: movieToWire(movie, artUrl),
        ...titleDetailsToWire(details, artUrl, imageUrl),
      }
    })

    router.rpc(CinemaService.method.getSeries, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const seriesId = parseInput(seriesIdSchema, req.seriesId)
      const series = await getLibrarySeriesById(ctx.db, seriesId, viewer.userId)
      if (!series) {
        throw new ConnectError('series not found', Code.NotFound)
      }
      const episodes = await getLibraryEpisodesBySeriesId(
        ctx.db,
        series.id,
        viewer.userId,
      )
      if (episodes.length === 0) {
        throw new ConnectError('series not found', Code.NotFound)
      }
      const details = await getTitleDetails(ctx.db, {
        kind: 'series',
        id: series.id,
      })
      return {
        series: seriesToWire(series, episodes, artUrl),
        ...titleDetailsToWire(details, artUrl, imageUrl),
      }
    })

    router.rpc(CinemaService.method.getTitle, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const lookup = titleLookupFromWire(req)
      const library =
        lookup.kind === 'movie'
          ? await getMovieTitle(ctx, lookup, viewer.userId)
          : await getSeriesTitle(ctx, lookup, viewer.userId)
      if (library) {
        return library
      }
      if (lookup.by === 'tmdb') {
        const outside = await withCatalogErrors(() =>
          getOutsideTitle(ctx, lookup.kind, lookup.tmdbId),
        )
        if (outside) {
          // Titles TMDB lists live are never stored, so the sweep learns of them here.
          const outsideSimilar = outside.similar.filter((s) => !s.libraryId)
          await recordUncheckedTitles(ctx.db, outsideSimilar)
          outside.similar = await keepAvailableSimilar(
            ctx.db,
            outside.similar,
            (s) => !s.libraryId,
          )
          return outsideTitleToWire(outside, imageUrl)
        }
      }
      throw new ConnectError(`${lookup.kind} not found`, Code.NotFound)
    })
  },
}
