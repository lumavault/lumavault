import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getPlayableMoviesPage } from '#/data/cinema/movie/get-movie-list.js'
import { getPlayableSeriesPage } from '#/data/cinema/series/get-series-list.js'
import { paged } from '#/lib/paging.js'
import type { ApiModule } from '#/server/modules.js'

import {
  createArtUrlSigner,
  movieToWire,
  requireCinemaAccess,
  seriesSummaryToWire,
} from './convert.js'
import { assertUuidCursor } from './title-list-convert.js'

export const module: ApiModule = {
  name: 'cinema-title-list',
  rpc(router, ctx) {
    const artUrl = createArtUrlSigner(ctx)

    router.rpc(CinemaService.method.listMovies, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const query = req.query.trim() || undefined
      const { rows, nextPageToken } = await paged(
        req,
        (after, limit) => {
          assertUuidCursor(after)
          return getPlayableMoviesPage(ctx.db, {
            userId: viewer.userId,
            query,
            after,
            limit,
          })
        },
        (m) => ({ createdAt: m.createdAt, id: m.id }),
      )
      return {
        movies: rows.map((m) => movieToWire(m, artUrl)),
        nextPageToken,
      }
    })

    router.rpc(CinemaService.method.listSeries, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const query = req.query.trim() || undefined
      const { rows, nextPageToken } = await paged(
        req,
        (after, limit) => {
          assertUuidCursor(after)
          return getPlayableSeriesPage(ctx.db, {
            userId: viewer.userId,
            query,
            after,
            limit,
          })
        },
        (s) => ({ createdAt: s.createdAt, id: s.id }),
      )
      return {
        series: rows.map((s) => seriesSummaryToWire(s, artUrl)),
        nextPageToken,
      }
    })

    router.rpc(CinemaService.method.listGenres, () => {
      throw new ConnectError(
        'ListGenres is not implemented',
        Code.Unimplemented,
      )
    })
  },
}
