import { artSlotDue, artSlotNeedsSync } from '#/data/cinema/art.js'
import {
  activeClaimOn,
  asDate,
  keysetAfterTz,
  keysetOrder,
  likeContains,
  uuid,
  type PageCursor,
} from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { and, desc, eq, ilike, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import type {
  CatalogSeriesSummary,
  PlayableSeriesSummary,
  SeriesArtTarget,
  SeriesHeader,
} from './types.js'

const posterClaim = alias(iamObjectClaims, 'series_poster_claim')
const backdropClaim = alias(iamObjectClaims, 'series_backdrop_claim')

// Per-series episode counts and latest file time. withFile counts only episodes with a file,
// which also drops series with none; otherwise every episode once in the library counts.
function seriesStats(db: DbOrTx, userId: string, withFile: boolean) {
  return db
    .select({
      seriesId: cinemaEpisodes.seriesId,
      addedAt: sql<Date | string>`max(${cinemaMediaFiles.addedAt})`.as(
        'series_added_at',
      ),
      totalEpisodeCount:
        sql<number>`count(distinct ${cinemaEpisodes.id})::int`.as(
          'total_episode_count',
        ),
      watchedEpisodeCount:
        sql<number>`count(distinct ${cinemaEpisodes.id}) filter (where ${cinemaWatchProgress.finished} is true)::int`.as(
          'watched_episode_count',
        ),
      totalSizeBytes:
        sql<string>`coalesce(sum(${iamObjectClaims.bytes}), 0)::bigint`.as(
          'total_size_bytes',
        ),
    })
    .from(cinemaEpisodes)
    .leftJoin(
      cinemaMediaFiles,
      eq(cinemaMediaFiles.episodeId, cinemaEpisodes.id),
    )
    .leftJoin(
      iamObjectClaims,
      eq(iamObjectClaims.objectId, cinemaMediaFiles.objectId),
    )
    .leftJoin(
      cinemaWatchProgress,
      and(
        eq(cinemaWatchProgress.episodeId, cinemaEpisodes.id),
        eq(cinemaWatchProgress.userId, userId),
      ),
    )
    .where(withFile ? isNotNull(cinemaMediaFiles.id) : undefined)
    .groupBy(cinemaEpisodes.seriesId)
    .as('series_stats')
}

interface SeriesQueryRow {
  series: typeof cinemaSeries.$inferSelect
  posterObjectId: string | null
  backdropObjectId: string | null
  watchedEpisodeCount: number
  totalEpisodeCount: number
  totalSizeBytes: string | bigint
  addedAt: Date | string | null
}

function toCatalogSeriesSummary(row: SeriesQueryRow): CatalogSeriesSummary {
  return {
    id: row.series.id,
    tmdbId: row.series.tmdbId,
    title: row.series.title,
    overview: row.series.overview,
    firstAirYear: row.series.firstAirYear,
    posterObjectId: row.posterObjectId,
    backdropObjectId: row.backdropObjectId,
    watchedEpisodeCount: Number(row.watchedEpisodeCount),
    totalEpisodeCount: Number(row.totalEpisodeCount),
    totalSizeBytes: BigInt(row.totalSizeBytes),
    createdAt: row.series.createdAt,
    addedAt: row.addedAt === null ? null : asDate(row.addedAt),
  }
}

// Narrows rows from a query on stats with withFile to playable series.
function toPlayableSeries(rows: SeriesQueryRow[]): PlayableSeriesSummary[] {
  return rows.flatMap((row) => {
    const series = toCatalogSeriesSummary(row)
    return series.addedAt ? [{ ...series, addedAt: series.addedAt }] : []
  })
}

function selectSeries(db: DbOrTx, userId: string, withFile: boolean) {
  const stats = seriesStats(db, userId, withFile)
  const query = db
    .select({
      series: cinemaSeries,
      posterObjectId: posterClaim.objectId,
      backdropObjectId: backdropClaim.objectId,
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
  return { query, stats }
}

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
  const { query } = selectSeries(db, userId, true)
  const rows = await query
    .where(eq(cinemaSeries.id, uuid(seriesId)))
    .limit(1)
    .catch(noRowsOnBadUuid)
  return toPlayableSeries(rows)[0] ?? null
}

/** One series once in the library, with caller counts over all its episodes, or null when missing. addedAt is null when no episode has a file. */
export async function getLibrarySeriesById(
  db: DbOrTx,
  seriesId: string,
  userId: string,
): Promise<CatalogSeriesSummary | null> {
  const { query } = selectSeries(db, userId, false)
  const [row] = await query
    .where(eq(cinemaSeries.id, uuid(seriesId)))
    .limit(1)
    .catch(noRowsOnBadUuid)
  return row ? toCatalogSeriesSummary(row) : null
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

/** A cursor-paged slice of playable series ordered by creation time and ID, with optional title search. */
export async function getPlayableSeriesPage(
  db: DbOrTx,
  options: {
    userId: string
    query?: string
    after?: PageCursor
    limit: number
  },
): Promise<PlayableSeriesSummary[]> {
  const { query } = selectSeries(db, options.userId, true)
  const pattern = options.query ? likeContains(options.query) : undefined
  const rows = await query
    .where(
      and(
        pattern ? ilike(cinemaSeries.title, pattern) : undefined,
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
  return toPlayableSeries(rows)
}

/** Playable series ordered by most recently added episode media file first. */
export async function getRecentlyAddedSeries(
  db: DbOrTx,
  options: { userId: string; limit: number },
): Promise<PlayableSeriesSummary[]> {
  const { query, stats } = selectSeries(db, options.userId, true)
  const rows = await query
    .orderBy(desc(stats.addedAt), desc(cinemaSeries.id))
    .limit(options.limit)
  return toPlayableSeries(rows)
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
  }))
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
