// Home's Recently Added shelf: playable movies and series, newest media file first.
import { ShelfKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getRecentlyAddedMovies } from '#/data/cinema/movie/get-home-movies.js'
import { getRecentlyAddedSeries } from '#/data/cinema/series/get-home-series.js'
import type { DbOrTx } from '#/db/index.js'

import { HOME_ROW_LIMIT, HOME_SHELF_TITLES } from './constants.js'
import {
  mergeLatest,
  type CatalogEntry,
  type HomeShelf,
} from './home-convert.js'

export async function buildRecentlyAddedShelf(
  db: DbOrTx,
  userId: string,
): Promise<HomeShelf<CatalogEntry>> {
  const options = { userId, limit: HOME_ROW_LIMIT }
  const [movies, series] = await Promise.all([
    getRecentlyAddedMovies(db, options),
    getRecentlyAddedSeries(db, options),
  ])
  const entries = mergeLatest<CatalogEntry>(
    [
      ...movies.map((movie) => ({
        sortAt: movie.addedAt,
        id: movie.id,
        value: { kind: 'movie' as const, movie },
      })),
      ...series.map((item) => ({
        sortAt: item.addedAt,
        id: item.id,
        value: { kind: 'series' as const, series: item },
      })),
    ],
    HOME_ROW_LIMIT,
  )
  return {
    kind: ShelfKind.RECENTLY_ADDED,
    title: HOME_SHELF_TITLES.recentlyAdded,
    entries,
  }
}
