import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getTitleCredits } from '#/data/cinema/credit/get-credit.js'
import { getLibraryEpisodesBySeriesId } from '#/data/cinema/episode/get-episode.js'
import { getTitleGenres } from '#/data/cinema/genre/get-title-genre.js'
import { getLibraryMovieById } from '#/data/cinema/movie/get-movie-page.js'
import { getLibrarySeriesById } from '#/data/cinema/series/get-series-page.js'
import { getSimilarTitles } from '#/data/cinema/similar-title/get-similar-title.js'
import type { TitleRef } from '#/data/cinema/title.js'
import { getTitleTrailers } from '#/data/cinema/trailer/get-trailer.js'
import type { DbOrTx } from '#/db/index.js'
import { parseInput, requiredUuidSchema } from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'

import { createCatalogImageUrlSigner } from './catalog-images.js'
import {
  createArtUrlSigner,
  movieToWire,
  requireCinemaAccess,
} from './convert.js'
import {
  seriesToWire,
  titleDetailsToWire,
  type TitleDetails,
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
  return { genres, credits, trailers, similar }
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

    router.rpc(CinemaService.method.getOutsideTitle, () => {
      throw new ConnectError(
        'GetOutsideTitle is not implemented',
        Code.Unimplemented,
      )
    })
  },
}
