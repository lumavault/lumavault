import type { DbOrTx } from '#/db/index.js'
import { cinemaReleaseHistory } from '#/db/schemas/cinema/release-history.js'
import { and, asc, desc, eq, isNull, or } from 'drizzle-orm'

import type { ReleaseHistoryLookupTarget, ReleaseHistoryRow } from './types.js'

const t = cinemaReleaseHistory

const DEFAULT_SHOW_LAYOUT_LIMIT = 20

/**
 * Lists release history rows applicable to a movie or series season, most recently used
 * first. For a series season, includes both season-specific rows and multi-season packs
 * (seasonNumber is null).
 */
export async function getReleaseHistoryForTarget(
  db: DbOrTx,
  target: ReleaseHistoryLookupTarget,
): Promise<ReleaseHistoryRow[]> {
  const where =
    target.kind === 'movie'
      ? eq(t.tmdbMovieId, target.tmdbMovieId)
      : and(
          eq(t.tmdbSeriesId, target.tmdbSeriesId),
          or(eq(t.seasonNumber, target.seasonNumber), isNull(t.seasonNumber)),
        )
  return db.select().from(t).where(where).orderBy(desc(t.lastUsedAt), asc(t.id))
}

/**
 * Lists the most recently used good release history rows for a series across all seasons,
 * so ranking can prefer releases that match the show's proven layout.
 */
export async function getShowPreferredLayout(
  db: DbOrTx,
  tmdbSeriesId: number,
  limit: number = DEFAULT_SHOW_LAYOUT_LIMIT,
): Promise<ReleaseHistoryRow[]> {
  return db
    .select()
    .from(t)
    .where(and(eq(t.tmdbSeriesId, tmdbSeriesId), eq(t.status, 'good')))
    .orderBy(desc(t.lastUsedAt), asc(t.id))
    .limit(limit)
}
