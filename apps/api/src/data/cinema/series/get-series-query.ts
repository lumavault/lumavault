import { mediaFileObjects } from '#/data/cinema/media-file/get-media-file-objects.js'
import { activeClaimOn, asDate } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { and, eq, isNotNull, sql } from 'drizzle-orm'
import { alias, type SelectedFields } from 'drizzle-orm/pg-core'

import type { CatalogSeriesSummary, PlayableSeriesSummary } from './types.js'

export const posterClaim = alias(iamObjectClaims, 'series_poster_claim')
export const backdropClaim = alias(iamObjectClaims, 'series_backdrop_claim')
export const backdropFullClaim = alias(
  iamObjectClaims,
  'series_backdrop_full_claim',
)

/**
 * Which series a series query keeps and which episodes it counts. true keeps series with a
 * playable episode and counts those. false keeps every series and counts every episode once
 * in the library. playableCounts keeps every series but counts only playable episodes, so a
 * fully evicted series counts 0.
 */
export type SeriesFiles = boolean | 'playableCounts'

// Per-series episode counts, latest file time, and size of every object the files still claim.
function seriesStats(db: DbOrTx, userId: string, withFile: SeriesFiles) {
  const objects = mediaFileObjects(db)
  const playableOnly =
    withFile === 'playableCounts'
      ? sql` and ${cinemaMediaFiles.id} is not null`
      : sql``
  return db
    .select({
      seriesId: cinemaEpisodes.seriesId,
      addedAt: sql<Date | string>`max(${cinemaMediaFiles.addedAt})`.as(
        'series_added_at',
      ),
      totalEpisodeCount:
        sql<number>`(count(distinct ${cinemaEpisodes.id}) filter (where true${playableOnly}))::int`.as(
          'total_episode_count',
        ),
      watchedEpisodeCount:
        sql<number>`count(distinct ${cinemaEpisodes.id}) filter (where ${cinemaWatchProgress.finished} is true${playableOnly})::int`.as(
          'watched_episode_count',
        ),
      totalSizeBytes:
        sql<string>`coalesce(sum(${iamObjectClaims.bytes}) filter (where ${iamObjectClaims.releasedAt} is null), 0)::bigint`.as(
          'total_size_bytes',
        ),
    })
    .from(cinemaEpisodes)
    .leftJoin(
      cinemaMediaFiles,
      eq(cinemaMediaFiles.episodeId, cinemaEpisodes.id),
    )
    .leftJoin(objects, eq(objects.mediaFileId, cinemaMediaFiles.id))
    .leftJoin(iamObjectClaims, eq(iamObjectClaims.objectId, objects.objectId))
    .leftJoin(
      cinemaWatchProgress,
      and(
        eq(cinemaWatchProgress.episodeId, cinemaEpisodes.id),
        eq(cinemaWatchProgress.userId, userId),
      ),
    )
    .where(withFile === true ? isNotNull(cinemaMediaFiles.id) : undefined)
    .groupBy(cinemaEpisodes.seriesId)
    .as('series_stats')
}

interface SeriesQueryRow {
  series: typeof cinemaSeries.$inferSelect
  posterObjectId: string | null
  backdropObjectId: string | null
  backdropFullObjectId: string | null
  watchedEpisodeCount: number
  totalEpisodeCount: number
  totalSizeBytes: string | bigint
  addedAt: Date | string | null
}

export function toCatalogSeriesSummary(
  row: SeriesQueryRow,
): CatalogSeriesSummary {
  return {
    id: row.series.id,
    tmdbId: row.series.tmdbId,
    title: row.series.title,
    overview: row.series.overview,
    firstAirYear: row.series.firstAirYear,
    ageRating: row.series.ageRating,
    tmdbScore: row.series.tmdbScore,
    posterObjectId: row.posterObjectId,
    backdropObjectId: row.backdropObjectId,
    backdropFullObjectId: row.backdropFullObjectId,
    watchedEpisodeCount: Number(row.watchedEpisodeCount),
    totalEpisodeCount: Number(row.totalEpisodeCount),
    totalSizeBytes: BigInt(row.totalSizeBytes),
    createdAt: row.series.createdAt,
    addedAt: row.addedAt === null ? null : asDate(row.addedAt),
  }
}

// Narrows rows from a query on stats with withFile to playable series.
export function toPlayableSeries(
  rows: SeriesQueryRow[],
): PlayableSeriesSummary[] {
  return rows.flatMap((row) => {
    const series = toCatalogSeriesSummary(row)
    return series.addedAt ? [{ ...series, addedAt: series.addedAt }] : []
  })
}

// Extra fields are selected beside the card columns, for reads that join more tables.
export function getSeriesQuery<E extends SelectedFields = Record<never, never>>(
  db: DbOrTx,
  userId: string,
  withFile: SeriesFiles,
  extra?: E,
) {
  const stats = seriesStats(db, userId, withFile)
  const query = db
    .select({
      ...(extra as E),
      series: cinemaSeries,
      posterObjectId: posterClaim.objectId,
      backdropObjectId: backdropClaim.objectId,
      backdropFullObjectId: backdropFullClaim.objectId,
      watchedEpisodeCount: stats.watchedEpisodeCount,
      totalEpisodeCount: stats.totalEpisodeCount,
      totalSizeBytes: stats.totalSizeBytes,
      addedAt: stats.addedAt,
    })
    .from(cinemaSeries)
    .innerJoin(stats, eq(stats.seriesId, cinemaSeries.id))
    .leftJoin(
      posterClaim,
      activeClaimOn(posterClaim, cinemaSeries.posterObjectId),
    )
    .leftJoin(
      backdropClaim,
      activeClaimOn(backdropClaim, cinemaSeries.backdropObjectId),
    )
    // A full copy from an older backdrop path would swap a different picture in over the
    // current one, so it only counts once it matches the smaller copy.
    .leftJoin(
      backdropFullClaim,
      and(
        activeClaimOn(backdropFullClaim, cinemaSeries.backdropFullObjectId),
        eq(
          cinemaSeries.backdropFullSyncedPath,
          cinemaSeries.backdropSyncedPath,
        ),
      ),
    )
  return { query, stats }
}
