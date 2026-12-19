import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  CinemaService,
  TitleSort,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  getPlayableMoviesPage,
  getRecentlyAddedMoviesPage,
} from '#/data/cinema/movie/get-movie-list.js'
import {
  getPlayableSeriesPage,
  getRecentlyAddedSeriesPage,
} from '#/data/cinema/series/get-series-list.js'
import type { PageCursor } from '#/data/sql.js'
import { paged } from '#/lib/paging.js'
import type { ApiModule } from '#/server/modules.js'

import {
  createArtUrlSigner,
  movieToWire,
  requireCinemaAccess,
  seriesSummaryToWire,
} from './convert.js'
import { catalogItemToWire, type CatalogEntry } from './home-convert.js'
import { assertUuidCursor } from './title-list-convert.js'

function entryCursor(entry: CatalogEntry): PageCursor {
  const title = entry.kind === 'movie' ? entry.movie : entry.series
  return { createdAt: title.addedAt, id: title.id }
}

// Newest first by millisecond file time, then ID descending, the order the page queries use.
function compareNewestFirst(a: CatalogEntry, b: CatalogEntry): number {
  const ca = entryCursor(a)
  const cb = entryCursor(b)
  const byTime = cb.createdAt.getTime() - ca.createdAt.getTime()
  if (byTime !== 0) {
    return byTime
  }
  return ca.id < cb.id ? 1 : ca.id > cb.id ? -1 : 0
}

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

    router.rpc(CinemaService.method.listTitles, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      if (
        req.genreId ||
        req.personId ||
        (req.sort !== TitleSort.UNSPECIFIED &&
          req.sort !== TitleSort.RECENTLY_ADDED)
      ) {
        throw new ConnectError(
          'ListTitles genre and person filters and other sorts are not implemented',
          Code.Unimplemented,
        )
      }
      if (!(req.kind in CatalogKind)) {
        throw new ConnectError('kind is not valid', Code.InvalidArgument)
      }
      const query = req.query.trim() || undefined
      const withMovies = req.kind !== CatalogKind.SERIES
      const withSeries = req.kind !== CatalogKind.MOVIE
      const { rows, nextPageToken } = await paged(
        req,
        async (after, limit) => {
          assertUuidCursor(after)
          const options = { userId: viewer.userId, query, after, limit }
          // Each table returns its own newest page; merging and cutting to the limit keeps the
          // combined page in the same order.
          const [movies, series] = await Promise.all([
            withMovies ? getRecentlyAddedMoviesPage(ctx.db, options) : [],
            withSeries ? getRecentlyAddedSeriesPage(ctx.db, options) : [],
          ])
          const entries: CatalogEntry[] = [
            ...movies.map((movie) => ({ kind: 'movie' as const, movie })),
            ...series.map((s) => ({ kind: 'series' as const, series: s })),
          ]
          return entries.sort(compareNewestFirst).slice(0, limit)
        },
        entryCursor,
      )
      return {
        items: rows.map((entry) => catalogItemToWire(entry, artUrl)),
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
