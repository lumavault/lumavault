import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  CinemaService,
  TitleSort,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getGenreTitleCounts } from '#/data/cinema/genre/get-genre-title-counts.js'
import { getRecentlyAddedMoviesPage } from '#/data/cinema/movie/get-movie-list.js'
import { getRecentlyAddedSeriesPage } from '#/data/cinema/series/get-series-list.js'
import type { PageCursor } from '#/data/sql.js'
import { paged } from '#/lib/paging.js'
import { parseInput, uuidSchema } from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'

import { createArtUrlSigner, requireCinemaAccess } from './convert.js'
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

    router.rpc(CinemaService.method.listTitles, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      if (
        req.personId ||
        (req.sort !== TitleSort.UNSPECIFIED &&
          req.sort !== TitleSort.RECENTLY_ADDED)
      ) {
        throw new ConnectError(
          'ListTitles person filter and other sorts are not implemented',
          Code.Unimplemented,
        )
      }
      if (!(req.kind in CatalogKind)) {
        throw new ConnectError('kind is not valid', Code.InvalidArgument)
      }
      const query = req.query.trim() || undefined
      const genreId = req.genreId || undefined
      if (genreId) {
        parseInput(uuidSchema, genreId, 'genre_id is not valid')
      }
      const withMovies = req.kind !== CatalogKind.SERIES
      const withSeries = req.kind !== CatalogKind.MOVIE
      const { rows, nextPageToken } = await paged(
        req,
        async (after, limit) => {
          assertUuidCursor(after)
          const options = {
            userId: viewer.userId,
            query,
            genreId,
            after,
            limit,
          }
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

    router.rpc(CinemaService.method.listGenres, async (_req, call) => {
      await requireCinemaAccess(call, ctx)
      const genres = await getGenreTitleCounts(ctx.db)
      return {
        genres: genres
          .map(({ id, name }) => ({ id, name }))
          .sort((a, b) =>
            a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1,
          ),
      }
    })
  },
}
