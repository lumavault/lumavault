// Keyset order shared by the movie and series list queries, so the title list router can merge
// both tables into one page in exactly the order Postgres returns each of them.
import {
  MISSING_SCORE_SORT,
  MISSING_YEAR_SORT,
} from '#/data/cinema/constants.js'
import { sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

export type TitleSortKind = 'recent' | 'title' | 'year' | 'score'

/** Where a title list page starts: the sort keys of the last title on the previous page. */
export interface TitleCursor {
  // An ISO time for recent, a number for year and score, null for title.
  value: string | number | null
  titleKey: string
  id: string
}

/** The SQL columns one table sorts by. value is left out for the title sort. */
export interface TitleSortColumns {
  value?: { expr: SQL; type: 'timestamptz' | 'integer' | 'real' }
  titleKey: SQL<string>
  id: AnyPgColumn
}

/**
 * The title as it sorts: lowercased, without a leading English article, compared byte by byte.
 * Byte order is what the router reproduces when it merges movies and series.
 */
export function titleSortKey(title: AnyPgColumn): SQL<string> {
  return sql<string>`regexp_replace(lower(${title}), '^(the|a|an)\\s+', '') collate "C"`
}

/**
 * The value column for a sort, newest or highest first. Missing years and scores map below any
 * stored one, so they sort last. Times are cut to milliseconds so a cursor round-trips.
 */
export function titleSortValue(
  sort: TitleSortKind,
  columns: {
    addedAt: AnyPgColumn | SQL.Aliased
    year: AnyPgColumn
    score: AnyPgColumn
  },
): TitleSortColumns['value'] {
  switch (sort) {
    case 'recent':
      return {
        expr: sql`date_trunc('milliseconds', ${columns.addedAt})`,
        type: 'timestamptz',
      }
    case 'year':
      return {
        expr: sql`coalesce(${columns.year}, ${MISSING_YEAR_SORT})`,
        type: 'integer',
      }
    case 'score':
      return {
        expr: sql`coalesce(${columns.score}, ${MISSING_SCORE_SORT})`,
        type: 'real',
      }
    case 'title':
      return undefined
  }
}

/** Value descending, then title key, then ID, the order every title list page uses. */
export function titleSortOrder(columns: TitleSortColumns): SQL[] {
  return [
    ...(columns.value ? [sql`${columns.value.expr} desc`] : []),
    sql`${columns.titleKey}`,
    sql`${columns.id}`,
  ]
}

/** Rows that sort after the cursor in titleSortOrder. */
export function titleSortAfter(
  columns: TitleSortColumns,
  cursor: TitleCursor,
): SQL {
  const rest = sql`(${columns.titleKey}, ${columns.id}) > (${cursor.titleKey}, ${cursor.id}::uuid)`
  if (!columns.value) {
    return rest
  }
  const value = sql`${cursor.value}::${sql.raw(columns.value.type)}`
  return sql`(${columns.value.expr} < ${value} or (${columns.value.expr} = ${value} and ${rest}))`
}

/** The cursor of one listed title, from the same values its sort columns read. */
export function titleCursorOf(
  sort: TitleSortKind,
  title: {
    id: string
    addedAt: Date
    year: number | null
    score: number | null
    titleKey: string
  },
): TitleCursor {
  const value =
    sort === 'recent'
      ? title.addedAt.toISOString()
      : sort === 'year'
        ? (title.year ?? MISSING_YEAR_SORT)
        : sort === 'score'
          ? (title.score ?? MISSING_SCORE_SORT)
          : null
  return { value, titleKey: title.titleKey, id: title.id }
}

/** Orders cursors the way titleSortOrder orders rows, so merged pages match each table's order. */
export function compareTitleCursors(a: TitleCursor, b: TitleCursor): number {
  if (a.value !== null && b.value !== null && a.value !== b.value) {
    // ISO times of one format compare correctly as strings.
    return a.value < b.value ? 1 : -1
  }
  const byTitle = Buffer.compare(
    Buffer.from(a.titleKey, 'utf8'),
    Buffer.from(b.titleKey, 'utf8'),
  )
  if (byTitle !== 0) {
    return byTitle
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}
