// Home's My List shelf: the caller's saved titles with a playable file, newest saved first.
import { ShelfKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  getHomeMyListMovies,
  getHomeMyListSeries,
} from '#/data/cinema/my-list/get-home-my-list.js'
import type { DbOrTx } from '#/db/index.js'

import { HOME_ROW_LIMIT, HOME_SHELF_TITLES } from './constants.js'
import {
  mergeLatest,
  type CatalogEntry,
  type HomeShelf,
} from './home-convert.js'

export async function buildMyListShelf(
  db: DbOrTx,
  userId: string,
): Promise<HomeShelf<CatalogEntry>> {
  const options = { userId, limit: HOME_ROW_LIMIT }
  const [movies, series] = await Promise.all([
    getHomeMyListMovies(db, options),
    getHomeMyListSeries(db, options),
  ])
  const entries = mergeLatest<CatalogEntry>(
    [
      ...movies.map((item) => ({
        sortAt: item.savedAt,
        id: item.title.id,
        value: { kind: 'movie' as const, movie: item.title },
      })),
      ...series.map((item) => ({
        sortAt: item.savedAt,
        id: item.title.id,
        value: { kind: 'series' as const, series: item.title },
      })),
    ],
    HOME_ROW_LIMIT,
  )
  return { kind: ShelfKind.MY_LIST, title: HOME_SHELF_TITLES.myList, entries }
}
