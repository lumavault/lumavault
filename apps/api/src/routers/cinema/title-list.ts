import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  CinemaService,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getPersonCreditsOnTitles } from '#/data/cinema/credit/get-credit.js'
import { getGenreTitleCounts } from '#/data/cinema/genre/get-genre-title-counts.js'
import { getTitlesPage } from '#/data/cinema/get-title-list.js'
import { getPersonById } from '#/data/cinema/person/get-person.js'
import { pageSize } from '#/lib/paging.js'
import { parseInput, uuidSchema } from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'

import { createArtUrlSigner, requireCinemaAccess } from './convert.js'
import { catalogItemToWire, titleKey } from './home-convert.js'
import {
  decodeTitleListToken,
  encodeTitleListToken,
  personCreditsToWire,
  titleIdsOf,
  titleSortFromWire,
  type TitleListFilters,
} from './title-list-convert.js'
import { personToWire } from './title-page-convert.js'

export const module: ApiModule = {
  name: 'cinema-title-list',
  rpc(router, ctx) {
    const artUrl = createArtUrlSigner(ctx)

    router.rpc(CinemaService.method.listTitles, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      if (!(req.kind in CatalogKind)) {
        throw new ConnectError('kind is not valid', Code.InvalidArgument)
      }
      const genreId = req.genreId || undefined
      if (genreId) {
        parseInput(uuidSchema, genreId, 'genre_id is not valid')
      }
      const personId = req.personId || undefined
      if (personId) {
        parseInput(uuidSchema, personId, 'person_id is not valid')
      }
      const filters: TitleListFilters = {
        sort: titleSortFromWire(req.sort),
        kind: req.kind,
        query: req.query.trim() || undefined,
        genreId,
        personId,
      }
      const size = pageSize(req.pageSize)
      const after = decodeTitleListToken(req.pageToken, filters)
      // One extra row tells whether another page follows.
      // An unknown person credits nothing, so the list comes back empty with no echo.
      const [person, merged] = await Promise.all([
        personId ? getPersonById(ctx.db, personId) : null,
        getTitlesPage(ctx.db, {
          userId: viewer.userId,
          query: filters.query,
          genreId,
          personId,
          sort: filters.sort,
          after,
          limit: size + 1,
          kinds: {
            movies: req.kind !== CatalogKind.SERIES,
            series: req.kind !== CatalogKind.MOVIE,
          },
        }),
      ])
      const rows = merged.slice(0, size)
      const nextPageToken =
        merged.length > size
          ? encodeTitleListToken(filters, rows[rows.length - 1]!.cursor)
          : ''
      // What the person did on each listed title, for the role under each card.
      const credits = personCreditsToWire(
        person
          ? await getPersonCreditsOnTitles(
              ctx.db,
              person.id,
              titleIdsOf(rows.map(({ entry }) => entry)),
            )
          : [],
      )
      return {
        items: rows.map(({ entry }) => ({
          item: catalogItemToWire(entry, artUrl).item,
          personCredit: credits.get(
            titleKey(
              entry.kind === 'movie'
                ? { kind: 'movie', id: entry.movie.id }
                : { kind: 'series', id: entry.series.id },
            ),
          ),
        })),
        nextPageToken,
        person: person ? personToWire(person, artUrl) : undefined,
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
