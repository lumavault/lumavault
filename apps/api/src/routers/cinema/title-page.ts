import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getLibraryEpisodesBySeriesId } from '#/data/cinema/episode/get-episode.js'
import { getLibraryMovieById } from '#/data/cinema/movie/get-movie-page.js'
import { getLibrarySeriesById } from '#/data/cinema/series/get-series-page.js'
import { parseInput, requiredUuidSchema } from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'

import {
  createArtUrlSigner,
  movieToWire,
  requireCinemaAccess,
} from './convert.js'
import { seriesToWire } from './title-page-convert.js'

const movieIdSchema = requiredUuidSchema('movie_id')
const seriesIdSchema = requiredUuidSchema('series_id')

export const module: ApiModule = {
  name: 'cinema-title-page',
  rpc(router, ctx) {
    const artUrl = createArtUrlSigner(ctx)

    router.rpc(CinemaService.method.getMovie, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const movieId = parseInput(movieIdSchema, req.movieId)
      const movie = await getLibraryMovieById(ctx.db, movieId, viewer.userId)
      if (!movie) {
        throw new ConnectError('movie not found', Code.NotFound)
      }
      return { movie: movieToWire(movie, artUrl) }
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
      return { series: seriesToWire(series, episodes, artUrl) }
    })

    router.rpc(CinemaService.method.getOutsideTitle, () => {
      throw new ConnectError(
        'GetOutsideTitle is not implemented',
        Code.Unimplemented,
      )
    })
  },
}
