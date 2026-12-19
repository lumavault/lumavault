// Keyset order shared by the movie and series list queries, so the title list can merge both
// tables into one page in exactly the order Postgres returns each of them.
import {
  MISSING_ADDED_AT_SORT,
  MISSING_SCORE_SORT,
  MISSING_YEAR_SORT,
} from '#/data/cinema/constants.js'
import { sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

export type TitleSortKind = 'recent' | 'title' | 'year' | 'score'

export type TitleMatchGroup = 0 | 1

/** What a movie or series list query lists, and from where. */
export interface TitleListOptions {
  userId: string
  // Matches a title or a credited person's name, ignoring case.
  query?: string
  genreId?: string
  personId?: string
  // Also lists titles whose files were all removed, marked not available. Search sets it;
  // ListTitles never does.
  includeEvicted?: boolean
  sort: TitleSortKind
  after?: TitleCursor
  limit: number
}

/** Where a title list page starts: the sort keys of the last title on the previous page. */
export interface TitleCursor {
  // 0 for a title that matches the text query by its title, 1 for one that matches only by a
  // credited person's name. Always 0 without a text query.
  group: TitleMatchGroup
  // An ISO time for recent, a number for year and score, null for title.
  value: string | number | null
  titleKey: string
  id: string
}

/**
 * The SQL columns one table sorts by. group is left out without a text query, and value for
 * the title sort.
 */
export interface TitleSortColumns {
  group?: SQL<number>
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
 * The value column for a sort, newest or highest first. Missing file times, years and scores
 * map below any stored one, so they sort last. Times are cut to milliseconds so a cursor
 * round-trips.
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
        expr: sql`coalesce(date_trunc('milliseconds', ${columns.addedAt}), ${MISSING_ADDED_AT_SORT}::timestamptz)`,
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

/** The match group column: 0 when the title itself matches the text query, else 1. */
export function titleMatchGroup(
  titleMatch: SQL | undefined,
): SQL<TitleMatchGroup> {
  return (
    titleMatch
      ? sql`(case when ${titleMatch} then 0 else 1 end)::integer`
      : sql`0::integer`
  ).mapWith((value) => Number(value) as TitleMatchGroup)
}

/** Match group, then value descending, then title key, then ID, the order every title list page uses. */
export function titleSortOrder(columns: TitleSortColumns): SQL[] {
  return [
    ...(columns.group ? [sql`${columns.group}`] : []),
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
  let after = sql`(${columns.titleKey}, ${columns.id}) > (${cursor.titleKey}, ${cursor.id}::uuid)`
  if (columns.value) {
    const value = sql`${cursor.value}::${sql.raw(columns.value.type)}`
    after = sql`(${columns.value.expr} < ${value} or (${columns.value.expr} = ${value} and ${after}))`
  }
  if (columns.group) {
    const group = sql`${cursor.group}::integer`
    after = sql`(${columns.group} > ${group} or (${columns.group} = ${group} and ${after}))`
  }
  return after
}

/** The cursor of one listed title, from the same values its sort columns read. */
export function titleCursorOf(
  sort: TitleSortKind,
  title: {
    id: string
    group: TitleMatchGroup
    addedAt: Date | null
    year: number | null
    score: number | null
    titleKey: string
  },
): TitleCursor {
  const value =
    sort === 'recent'
      ? (title.addedAt?.toISOString() ?? MISSING_ADDED_AT_SORT)
      : sort === 'year'
        ? (title.year ?? MISSING_YEAR_SORT)
        : sort === 'score'
          ? (title.score ?? MISSING_SCORE_SORT)
          : null
  return { group: title.group, value, titleKey: title.titleKey, id: title.id }
}

/** Orders cursors the way titleSortOrder orders rows, so merged pages match each table's order. */
export function compareTitleCursors(a: TitleCursor, b: TitleCursor): number {
  if (a.group !== b.group) {
    return a.group - b.group
  }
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
