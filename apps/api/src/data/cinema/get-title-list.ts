import { getMoviesPage } from '#/data/cinema/movie/get-movie-list.js'
import type { CatalogMovie } from '#/data/cinema/movie/types.js'
import { getSeriesPage } from '#/data/cinema/series/get-series-list.js'
import type { CatalogSeriesSummary } from '#/data/cinema/series/types.js'
import {
  compareTitleCursors,
  type TitleCursor,
  type TitleListOptions,
} from '#/data/cinema/title-sort.js'
import type { DbOrTx } from '#/db/index.js'

/** One listed movie or series. addedAt is null only for an evicted title. */
export type TitleListEntry =
  | { kind: 'movie'; movie: CatalogMovie }
  | { kind: 'series'; series: CatalogSeriesSummary }

/**
 * Up to limit movies and series after the cursor, in one order. kinds picks which tables are
 * read, and a blank text query lists every title. Each entry comes with its cursor, so the caller can issue the next page's token.
 */
export async function getTitlesPage(
  db: DbOrTx,
  options: TitleListOptions & { kinds: { movies: boolean; series: boolean } },
): Promise<{ entry: TitleListEntry; cursor: TitleCursor }[]> {
  const query = options.query?.trim() || undefined
  const tableOptions = { ...options, query }
  // Each table returns its own first rows after the cursor in the same order; merging them
  // by the same keys and cutting to the limit keeps the combined page in that order.
  const [movies, series] = await Promise.all([
    options.kinds.movies ? getMoviesPage(db, tableOptions) : [],
    options.kinds.series ? getSeriesPage(db, tableOptions) : [],
  ])
  return [
    ...movies.map(({ movie, cursor }) => ({
      entry: { kind: 'movie' as const, movie },
      cursor,
    })),
    ...series.map(({ series: s, cursor }) => ({
      entry: { kind: 'series' as const, series: s },
      cursor,
    })),
  ]
    .sort((a, b) => compareTitleCursors(a.cursor, b.cursor))
    .slice(0, options.limit)
}
