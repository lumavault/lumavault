import { artSlotDue, artSlotNeedsSync } from '#/data/cinema/art.js'
import {
  activeClaimOn,
  keysetAfterTz,
  keysetOrder,
  uuid,
  type PageCursor,
} from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { and, eq, inArray, or } from 'drizzle-orm'

import {
  backdropClaim,
  backdropFullClaim,
  getSeriesQuery,
  posterClaim,
  toCatalogSeriesSummary,
  toPlayableSeries,
} from './get-series-query.js'
import type {
  CatalogSeriesSummary,
  PlayableSeriesSummary,
  SeriesArtTarget,
  SeriesHeader,
} from './types.js'

/** Series titles and active art claims for a batch of series IDs. */
export async function getSeriesHeadersByIds(
  db: DbOrTx,
  seriesIds: string[],
): Promise<Map<string, SeriesHeader>> {
  if (seriesIds.length === 0) {
    return new Map()
  }
  const rows = await db
    .select({
      id: cinemaSeries.id,
      title: cinemaSeries.title,
      posterObjectId: posterClaim.objectId,
      backdropObjectId: backdropClaim.objectId,
    })
    .from(cinemaSeries)
    .leftJoin(
      posterClaim,
      activeClaimOn(posterClaim, cinemaSeries.posterObjectId),
    )
    .leftJoin(
      backdropClaim,
      activeClaimOn(backdropClaim, cinemaSeries.backdropObjectId),
    )
    .where(inArray(cinemaSeries.id, seriesIds))
  return new Map(rows.map((row) => [row.id, row]))
}

/** One playable series summary with caller counts, or null when missing or it has no playable episodes. */
export async function getPlayableSeriesById(
  db: DbOrTx,
  seriesId: string,
  userId: string,
): Promise<PlayableSeriesSummary | null> {
  const { query } = getSeriesQuery(db, userId, true)
  const rows = await query
    .where(eq(cinemaSeries.id, uuid(seriesId)))
    .limit(1)
    .catch(noRowsOnBadUuid)
  return toPlayableSeries(rows)[0] ?? null
}

/** Library series IDs keyed by TMDB ID, for only the given series with at least one playable episode. */
export async function getPlayableSeriesIdsByTmdbIds(
  db: DbOrTx,
  tmdbIds: number[],
): Promise<Map<number, string>> {
  if (tmdbIds.length === 0) {
    return new Map()
  }
  const rows = await db
    .selectDistinct({ id: cinemaSeries.id, tmdbId: cinemaSeries.tmdbId })
    .from(cinemaSeries)
    .innerJoin(cinemaEpisodes, eq(cinemaEpisodes.seriesId, cinemaSeries.id))
    .innerJoin(
      cinemaMediaFiles,
      eq(cinemaMediaFiles.episodeId, cinemaEpisodes.id),
    )
    .where(inArray(cinemaSeries.tmdbId, tmdbIds))
  return new Map(rows.map((row) => [row.tmdbId, row.id]))
}

/**
 * Library series by TMDB ID, counting only playable episodes as Browse does, so a fully evicted
 * series comes back with 0 episodes and marked not available. TMDB IDs with no library series
 * are left out.
 */
export async function getSeriesByTmdbIds(
  db: DbOrTx,
  tmdbIds: number[],
  userId: string,
): Promise<CatalogSeriesSummary[]> {
  if (tmdbIds.length === 0) {
    return []
  }
  const { query } = getSeriesQuery(db, userId, 'playableCounts')
  const rows = await query.where(inArray(cinemaSeries.tmdbId, tmdbIds))
  return rows.map(toCatalogSeriesSummary)
}

/** Keyset-paged series whose poster or backdrop needs copying, replacing, or clearing. */
export async function getSeriesNeedingArt(
  db: DbOrTx,
  options: { after?: PageCursor; limit: number; now: Date },
): Promise<SeriesArtTarget[]> {
  const rows = await db
    .select({
      series: cinemaSeries,
      posterClaim: { objectId: posterClaim.objectId },
      backdropClaim: { objectId: backdropClaim.objectId },
      backdropFullClaim: { objectId: backdropFullClaim.objectId },
    })
    .from(cinemaSeries)
    .leftJoin(
      posterClaim,
      activeClaimOn(posterClaim, cinemaSeries.posterObjectId),
    )
    .leftJoin(
      backdropClaim,
      activeClaimOn(backdropClaim, cinemaSeries.backdropObjectId),
    )
    .leftJoin(
      backdropFullClaim,
      activeClaimOn(backdropFullClaim, cinemaSeries.backdropFullObjectId),
    )
    .where(
      and(
        or(
          and(
            artSlotNeedsSync(
              cinemaSeries.posterPath,
              cinemaSeries.posterSyncedPath,
              cinemaSeries.posterObjectId,
              posterClaim.objectId,
            ),
            artSlotDue(
              cinemaSeries.posterPath,
              cinemaSeries.posterNextTryAt,
              cinemaSeries.posterGaveUpPath,
              options.now,
            ),
          ),
          and(
            artSlotNeedsSync(
              cinemaSeries.backdropPath,
              cinemaSeries.backdropSyncedPath,
              cinemaSeries.backdropObjectId,
              backdropClaim.objectId,
            ),
            artSlotDue(
              cinemaSeries.backdropPath,
              cinemaSeries.backdropNextTryAt,
              cinemaSeries.backdropGaveUpPath,
              options.now,
            ),
          ),
          and(
            artSlotNeedsSync(
              cinemaSeries.backdropPath,
              cinemaSeries.backdropFullSyncedPath,
              cinemaSeries.backdropFullObjectId,
              backdropFullClaim.objectId,
            ),
            artSlotDue(
              cinemaSeries.backdropPath,
              cinemaSeries.backdropFullNextTryAt,
              cinemaSeries.backdropFullGaveUpPath,
              options.now,
            ),
          ),
        ),
        options.after
          ? keysetAfterTz(
              cinemaSeries.createdAt,
              cinemaSeries.id,
              options.after,
            )
          : undefined,
      ),
    )
    .orderBy(...keysetOrder(cinemaSeries.createdAt, cinemaSeries.id))
    .limit(options.limit)

  return rows.map((row) => ({
    id: row.series.id,
    createdAt: row.series.createdAt,
    posterPath: row.series.posterPath,
    posterSyncedPath: row.series.posterSyncedPath,
    posterObjectId: row.series.posterObjectId,
    posterClaimActive: row.posterClaim !== null,
    posterRetry: {
      failures: row.series.posterFailures,
      nextTryAt: row.series.posterNextTryAt,
      gaveUpPath: row.series.posterGaveUpPath,
    },
    backdropPath: row.series.backdropPath,
    backdropSyncedPath: row.series.backdropSyncedPath,
    backdropObjectId: row.series.backdropObjectId,
    backdropClaimActive: row.backdropClaim !== null,
    backdropRetry: {
      failures: row.series.backdropFailures,
      nextTryAt: row.series.backdropNextTryAt,
      gaveUpPath: row.series.backdropGaveUpPath,
    },
    backdropFullSyncedPath: row.series.backdropFullSyncedPath,
    backdropFullObjectId: row.series.backdropFullObjectId,
    backdropFullClaimActive: row.backdropFullClaim !== null,
    backdropFullRetry: {
      failures: row.series.backdropFullFailures,
      nextTryAt: row.series.backdropFullNextTryAt,
      gaveUpPath: row.series.backdropFullGaveUpPath,
    },
  }))
}

/** Stored original languages keyed by TMDB ID, for only the given series that have one. */
export async function getSeriesLanguagesByTmdbIds(
  db: DbOrTx,
  tmdbIds: number[],
): Promise<Map<number, string>> {
  if (tmdbIds.length === 0) {
    return new Map()
  }
  const rows = await db
    .select({
      tmdbId: cinemaSeries.tmdbId,
      originalLanguage: cinemaSeries.originalLanguage,
    })
    .from(cinemaSeries)
    .where(inArray(cinemaSeries.tmdbId, tmdbIds))
  return new Map(
    rows.flatMap((row) =>
      row.originalLanguage ? [[row.tmdbId, row.originalLanguage]] : [],
    ),
  )
}

/** A series' TMDB ID and stored original language, or null when the series does not exist. */
export async function getSeriesLanguageById(
  db: DbOrTx,
  seriesId: string,
): Promise<{ tmdbId: number; originalLanguage: string | null } | null> {
  const [row] = await db
    .select({
      tmdbId: cinemaSeries.tmdbId,
      originalLanguage: cinemaSeries.originalLanguage,
    })
    .from(cinemaSeries)
    .where(eq(cinemaSeries.id, uuid(seriesId)))
    .limit(1)
    .catch(noRowsOnBadUuid)
  return row ?? null
}
