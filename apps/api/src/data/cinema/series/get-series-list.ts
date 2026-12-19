import {
  titleCursorOf,
  titleSortAfter,
  titleSortKey,
  titleSortOrder,
  titleSortValue,
  type TitleCursor,
  type TitleSortColumns,
  type TitleSortKind,
} from '#/data/cinema/title-sort.js'
import { likeContains } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaSeries } from '#/db/schemas/cinema.js'
import { cinemaTitleGenres } from '#/db/schemas/cinema/discovery.js'
import { and, eq, ilike, inArray } from 'drizzle-orm'

import { getSeriesQuery, toPlayableSeries } from './get-series-query.js'
import type { PlayableSeriesSummary } from './types.js'

/**
 * A cursor-paged slice of playable series in the chosen sort, with optional title search and
 * genre filter. Each series comes with its cursor, so the caller can merge it with movies.
 */
export async function getSeriesPage(
  db: DbOrTx,
  options: {
    userId: string
    query?: string
    genreId?: string
    sort: TitleSortKind
    after?: TitleCursor
    limit: number
  },
): Promise<{ series: PlayableSeriesSummary; cursor: TitleCursor }[]> {
  const titleKey = titleSortKey(cinemaSeries.title)
  const { query, stats } = getSeriesQuery(db, options.userId, true, {
    titleKey,
  })
  const columns: TitleSortColumns = {
    value: titleSortValue(options.sort, {
      addedAt: stats.addedAt,
      year: cinemaSeries.firstAirYear,
      score: cinemaSeries.tmdbScore,
    }),
    titleKey,
    id: cinemaSeries.id,
  }
  const pattern = options.query ? likeContains(options.query) : undefined
  const rows = await query
    .where(
      and(
        pattern ? ilike(cinemaSeries.title, pattern) : undefined,
        options.genreId
          ? inArray(
              cinemaSeries.id,
              db
                .select({ id: cinemaTitleGenres.seriesId })
                .from(cinemaTitleGenres)
                .where(eq(cinemaTitleGenres.genreId, options.genreId)),
            )
          : undefined,
        options.after ? titleSortAfter(columns, options.after) : undefined,
      ),
    )
    .orderBy(...titleSortOrder(columns))
    .limit(options.limit)
  return rows.flatMap((row) =>
    toPlayableSeries([row]).map((series) => ({
      series,
      cursor: titleCursorOf(options.sort, {
        id: series.id,
        addedAt: series.addedAt,
        year: series.firstAirYear,
        score: series.tmdbScore,
        titleKey: row.titleKey,
      }),
    })),
  )
}
