import {
  getTitleIdsCreditingName,
  getTitleIdsCreditingPerson,
} from '#/data/cinema/credit/get-credit.js'
import {
  titleCursorOf,
  titleMatchGroup,
  titleSortAfter,
  titleSortKey,
  titleSortOrder,
  titleSortValue,
  type TitleCursor,
  type TitleListOptions,
  type TitleSortColumns,
} from '#/data/cinema/title-sort.js'
import { likeContains } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaSeries } from '#/db/schemas/cinema.js'
import { cinemaTitleGenres } from '#/db/schemas/cinema/discovery.js'
import { and, eq, ilike, inArray, or } from 'drizzle-orm'

import { getSeriesQuery, toCatalogSeriesSummary } from './get-series-query.js'
import type { CatalogSeriesSummary } from './types.js'

/**
 * A cursor-paged slice of series in the chosen sort, with optional text search and genre and
 * person filters. Only series with a playable episode are listed unless includeEvicted is set.
 * Either way only playable episodes count, so a fully evicted series counts 0. Each series comes with
 * its cursor, so the caller can merge it with movies.
 */
export async function getSeriesPage(
  db: DbOrTx,
  options: TitleListOptions,
): Promise<{ series: CatalogSeriesSummary; cursor: TitleCursor }[]> {
  const titleKey = titleSortKey(cinemaSeries.title)
  const titleMatch = options.query
    ? ilike(cinemaSeries.title, likeContains(options.query))
    : undefined
  const group = titleMatchGroup(titleMatch)
  const { query, stats } = getSeriesQuery(
    db,
    options.userId,
    options.includeEvicted ? 'playableCounts' : true,
    { titleKey, group },
  )
  const columns: TitleSortColumns = {
    group: titleMatch ? group : undefined,
    value: titleSortValue(options.sort, {
      addedAt: stats.addedAt,
      year: cinemaSeries.firstAirYear,
      score: cinemaSeries.tmdbScore,
    }),
    titleKey,
    id: cinemaSeries.id,
  }
  const rows = await query
    .where(
      and(
        options.query
          ? or(
              titleMatch,
              inArray(
                cinemaSeries.id,
                getTitleIdsCreditingName(db, 'seriesId', options.query),
              ),
            )
          : undefined,
        options.genreId
          ? inArray(
              cinemaSeries.id,
              db
                .select({ id: cinemaTitleGenres.seriesId })
                .from(cinemaTitleGenres)
                .where(eq(cinemaTitleGenres.genreId, options.genreId)),
            )
          : undefined,
        options.personId
          ? inArray(
              cinemaSeries.id,
              getTitleIdsCreditingPerson(db, 'seriesId', options.personId),
            )
          : undefined,
        options.after ? titleSortAfter(columns, options.after) : undefined,
      ),
    )
    .orderBy(...titleSortOrder(columns))
    .limit(options.limit)
  return rows.map((row) => {
    const series = toCatalogSeriesSummary(row)
    return {
      series,
      cursor: titleCursorOf(options.sort, {
        id: series.id,
        group: row.group,
        addedAt: series.addedAt,
        year: series.firstAirYear,
        score: series.tmdbScore,
        titleKey: row.titleKey,
      }),
    }
  })
}
