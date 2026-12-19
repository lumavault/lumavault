import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  CinemaService,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getGenreTitleCounts } from '#/data/cinema/genre/get-genre-title-counts.js'
import { getMoviesPage } from '#/data/cinema/movie/get-movie-list.js'
import { getSeriesPage } from '#/data/cinema/series/get-series-list.js'
import {
  compareTitleCursors,
  type TitleCursor,
} from '#/data/cinema/title-sort.js'
import { pageSize } from '#/lib/paging.js'
import { parseInput, uuidSchema } from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'

import { createArtUrlSigner, requireCinemaAccess } from './convert.js'
import { catalogItemToWire, type CatalogEntry } from './home-convert.js'
import {
  decodeTitleListToken,
  encodeTitleListToken,
  titleSortFromWire,
  type TitleListFilters,
} from './title-list-convert.js'

export const module: ApiModule = {
  name: 'cinema-title-list',
  rpc(router, ctx) {
    const artUrl = createArtUrlSigner(ctx)

    router.rpc(CinemaService.method.listTitles, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      if (req.personId) {
        throw new ConnectError(
          'ListTitles person filter is not implemented',
          Code.Unimplemented,
        )
      }
      if (!(req.kind in CatalogKind)) {
        throw new ConnectError('kind is not valid', Code.InvalidArgument)
      }
      const genreId = req.genreId || undefined
      if (genreId) {
        parseInput(uuidSchema, genreId, 'genre_id is not valid')
      }
      const filters: TitleListFilters = {
        sort: titleSortFromWire(req.sort),
        kind: req.kind,
        query: req.query.trim() || undefined,
        genreId,
      }
      const size = pageSize(req.pageSize)
      const after = decodeTitleListToken(req.pageToken, filters)
      // One extra row tells whether another page follows.
      const options = {
        userId: viewer.userId,
        query: filters.query,
        genreId,
        sort: filters.sort,
        after,
        limit: size + 1,
      }
      // Each table returns its own first rows after the cursor in the same order; merging them
      // by the same keys and cutting to the limit keeps the combined page in that order.
      const [movies, series] = await Promise.all([
        req.kind !== CatalogKind.SERIES ? getMoviesPage(ctx.db, options) : [],
        req.kind !== CatalogKind.MOVIE ? getSeriesPage(ctx.db, options) : [],
      ])
      const merged: { entry: CatalogEntry; cursor: TitleCursor }[] = [
        ...movies.map(({ movie, cursor }) => ({
          entry: { kind: 'movie' as const, movie },
          cursor,
        })),
        ...series.map(({ series: s, cursor }) => ({
          entry: { kind: 'series' as const, series: s },
          cursor,
        })),
      ].sort((a, b) => compareTitleCursors(a.cursor, b.cursor))
      const rows = merged.slice(0, size)
      const nextPageToken =
        merged.length > size
          ? encodeTitleListToken(filters, rows[rows.length - 1]!.cursor)
          : ''
      return {
        items: rows.map(({ entry }) => catalogItemToWire(entry, artUrl)),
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
