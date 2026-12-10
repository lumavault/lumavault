import { artSlotDue, artSlotNeedsSync } from '#/data/cinema/art.js'
import { getSeriesHeadersByIds } from '#/data/cinema/series/get-series.js'
import type { WatchProgressRow } from '#/data/cinema/watch-progress/types.js'
import {
  activeClaimOn,
  asDate,
  big,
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
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  or,
  sql,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import type {
  CatalogEpisode,
  ContinueWatchingEpisodeRow,
  EpisodeArtTarget,
  PlayableEpisode,
} from './types.js'

const stillClaim = alias(iamObjectClaims, 'episode_still_claim')

interface EpisodeActivity {
  episodeId: string
  seriesId: string
  seasonNumber: number
  episodeNumber: number
  positionMs: bigint
  finished: boolean
  updatedAt: Date
}

interface EpisodeQueryRow {
  episode: typeof cinemaEpisodes.$inferSelect
  stillObjectId: string | null
  addedAt: Date | string | null
  progress: WatchProgressRow | null
}

function toCatalogEpisode(row: EpisodeQueryRow): CatalogEpisode {
  return {
    id: row.episode.id,
    seriesId: row.episode.seriesId,
    tmdbId: row.episode.tmdbId,
    seasonNumber: row.episode.seasonNumber,
    episodeNumber: row.episode.episodeNumber,
    title: row.episode.title,
    overview: row.episode.overview,
    runtimeMinutes: row.episode.runtimeMinutes,
    stillObjectId: row.stillObjectId,
    airDate: row.episode.airDate,
    addedAt: row.addedAt === null ? null : asDate(row.addedAt),
    progress: row.progress,
  }
}

// Catalog episodes left joined to their files; library reads add hasFile so episodes with no file stay hidden.
function selectEpisodes(db: DbOrTx, userId: string) {
  const episodeFiles = db
    .select({
      episodeId: cinemaMediaFiles.episodeId,
      addedAt: sql<Date | string>`max(${cinemaMediaFiles.addedAt})`.as(
        'episode_added_at',
      ),
    })
    .from(cinemaMediaFiles)
    .where(isNotNull(cinemaMediaFiles.episodeId))
    .groupBy(cinemaMediaFiles.episodeId)
    .as('episode_files')

  const query = db
    .select({
      episode: cinemaEpisodes,
      stillObjectId: stillClaim.objectId,
      addedAt: episodeFiles.addedAt,
      progress: cinemaWatchProgress,
    })
    .from(cinemaEpisodes)
    .leftJoin(episodeFiles, eq(episodeFiles.episodeId, cinemaEpisodes.id))
    .leftJoin(
      cinemaWatchProgress,
      and(
        eq(cinemaWatchProgress.episodeId, cinemaEpisodes.id),
        eq(cinemaWatchProgress.userId, userId),
      ),
    )
    .leftJoin(
      stillClaim,
      activeClaimOn(stillClaim, cinemaEpisodes.stillObjectId),
    )
  return { query, hasFile: isNotNull(episodeFiles.episodeId) }
}

/** All playable episodes of one series ordered by season and episode number ascending. */
export async function getPlayableEpisodesBySeriesId(
  db: DbOrTx,
  seriesId: string,
  userId: string,
): Promise<PlayableEpisode[]> {
  const { query, hasFile } = selectEpisodes(db, userId)
  const rows = await query
    .where(and(hasFile, eq(cinemaEpisodes.seriesId, uuid(seriesId))))
    .orderBy(
      asc(cinemaEpisodes.seasonNumber),
      asc(cinemaEpisodes.episodeNumber),
    )
    .catch(noRowsOnBadUuid)
  // Narrows the hasFile rows to playable episodes.
  return rows.flatMap((row) => {
    const episode = toCatalogEpisode(row)
    return episode.addedAt ? [{ ...episode, addedAt: episode.addedAt }] : []
  })
}

/** All episodes of one series once in the library, file or not, ordered by season and episode number ascending. */
export async function getLibraryEpisodesBySeriesId(
  db: DbOrTx,
  seriesId: string,
  userId: string,
): Promise<CatalogEpisode[]> {
  const { query } = selectEpisodes(db, userId)
  const rows = await query
    .where(eq(cinemaEpisodes.seriesId, uuid(seriesId)))
    .orderBy(
      asc(cinemaEpisodes.seasonNumber),
      asc(cinemaEpisodes.episodeNumber),
    )
    .catch(noRowsOnBadUuid)
  return rows.map(toCatalogEpisode)
}

function isAfterEpisode(
  candidate: CatalogEpisode,
  seasonNumber: number,
  episodeNumber: number,
): boolean {
  return (
    candidate.seasonNumber > seasonNumber ||
    (candidate.seasonNumber === seasonNumber &&
      candidate.episodeNumber > episodeNumber)
  )
}

// Picks the single Continue Watching episode for one series from activity ordered newest first.
// Episodes come from the catalog, so an episode whose file was removed is still picked rather
// than skipped, and shows as not available.
function pickContinueEpisode(
  activity: EpisodeActivity[],
  episodes: CatalogEpisode[],
): {
  episode: CatalogEpisode
  progress: WatchProgressRow | null
  activityAt: Date
} | null {
  const byId = new Map(episodes.map((ep) => [ep.id, ep]))
  for (const row of activity) {
    if (!row.finished && row.positionMs > 0n) {
      const ep = byId.get(row.episodeId)
      if (ep?.progress) {
        return { episode: ep, progress: ep.progress, activityAt: row.updatedAt }
      }
      continue
    }
    if (row.finished) {
      const next = episodes.find(
        (ep) =>
          isAfterEpisode(ep, row.seasonNumber, row.episodeNumber) &&
          !ep.progress?.finished,
      )
      if (!next) {
        return null
      }
      const nextProgress =
        next.progress && next.progress.positionMs > 0n ? next.progress : null
      return {
        episode: next,
        progress: nextProgress,
        activityAt: row.updatedAt,
      }
    }
  }
  return null
}

/**
 * In-progress episodes and queued next unwatched episodes after a finished episode, at most
 * one entry per series, ordered by the caller's most recent activity. Episodes whose file was
 * removed stay listed, with addedAt null.
 */
export async function getContinueWatchingEpisodes(
  db: DbOrTx,
  options: { userId: string; limit: number },
): Promise<ContinueWatchingEpisodeRow[]> {
  const activityRows = await db
    .select({
      episodeId: cinemaEpisodes.id,
      seriesId: cinemaEpisodes.seriesId,
      seasonNumber: cinemaEpisodes.seasonNumber,
      episodeNumber: cinemaEpisodes.episodeNumber,
      positionMs: cinemaWatchProgress.positionMs,
      finished: cinemaWatchProgress.finished,
      updatedAt: cinemaWatchProgress.updatedAt,
    })
    .from(cinemaWatchProgress)
    .innerJoin(
      cinemaEpisodes,
      eq(cinemaEpisodes.id, cinemaWatchProgress.episodeId),
    )
    .where(
      and(
        eq(cinemaWatchProgress.userId, options.userId),
        or(
          eq(cinemaWatchProgress.finished, true),
          gt(cinemaWatchProgress.positionMs, big(0n)),
        ),
      ),
    )
    .orderBy(desc(cinemaWatchProgress.updatedAt), desc(cinemaWatchProgress.id))

  if (activityRows.length === 0) {
    return []
  }

  const activityBySeries = new Map<string, EpisodeActivity[]>()
  for (const row of activityRows) {
    const list = activityBySeries.get(row.seriesId) ?? []
    list.push(row)
    activityBySeries.set(row.seriesId, list)
  }

  const seriesIds = [...activityBySeries.keys()]
  const [episodeRows, seriesHeaders] = await Promise.all([
    selectEpisodes(db, options.userId)
      .query.where(inArray(cinemaEpisodes.seriesId, seriesIds))
      .orderBy(
        asc(cinemaEpisodes.seasonNumber),
        asc(cinemaEpisodes.episodeNumber),
      ),
    getSeriesHeadersByIds(db, seriesIds),
  ])

  const episodesBySeries = new Map<string, CatalogEpisode[]>()
  for (const row of episodeRows) {
    const ep = toCatalogEpisode(row)
    const list = episodesBySeries.get(ep.seriesId) ?? []
    list.push(ep)
    episodesBySeries.set(ep.seriesId, list)
  }

  const results: ContinueWatchingEpisodeRow[] = []
  for (const [seriesId, activity] of activityBySeries) {
    const header = seriesHeaders.get(seriesId)
    const episodes = episodesBySeries.get(seriesId)
    if (!header || !episodes) {
      continue
    }
    const picked = pickContinueEpisode(activity, episodes)
    if (picked) {
      results.push({
        seriesId,
        seriesTitle: header.title,
        seriesPosterObjectId: header.posterObjectId,
        seriesBackdropObjectId: header.backdropObjectId,
        ...picked,
      })
    }
  }

  results.sort((a, b) => {
    const diff = b.activityAt.getTime() - a.activityAt.getTime()
    return diff !== 0 ? diff : b.episode.id.localeCompare(a.episode.id)
  })
  return results.slice(0, options.limit)
}

/**
 * The library episode for a series TMDB ID and episode numbers, with or without a file, or null
 * when it was never added.
 */
export async function getEpisodeIdByTmdbIds(
  db: DbOrTx,
  key: { tmdbSeriesId: number; seasonNumber: number; episodeNumber: number },
): Promise<string | null> {
  const [row] = await db
    .select({ id: cinemaEpisodes.id })
    .from(cinemaEpisodes)
    .innerJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .where(
      and(
        eq(cinemaSeries.tmdbId, key.tmdbSeriesId),
        eq(cinemaEpisodes.seasonNumber, key.seasonNumber),
        eq(cinemaEpisodes.episodeNumber, key.episodeNumber),
      ),
    )
    .limit(1)
  return row?.id ?? null
}

/** A library episode's series TMDB ID and episode numbers, or null when it does not exist. */
export async function getEpisodeTmdbIds(
  db: DbOrTx,
  episodeId: string,
): Promise<{
  tmdbSeriesId: number
  seasonNumber: number
  episodeNumber: number
} | null> {
  const [row] = await db
    .select({
      tmdbSeriesId: cinemaSeries.tmdbId,
      seasonNumber: cinemaEpisodes.seasonNumber,
      episodeNumber: cinemaEpisodes.episodeNumber,
    })
    .from(cinemaEpisodes)
    .innerJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .where(eq(cinemaEpisodes.id, uuid(episodeId)))
    .limit(1)
    .catch(noRowsOnBadUuid)
  return row ?? null
}

/** The series an episode belongs to, or null when the episode does not exist. */
export async function getEpisodeSeriesId(
  db: DbOrTx,
  episodeId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ seriesId: cinemaEpisodes.seriesId })
    .from(cinemaEpisodes)
    .where(eq(cinemaEpisodes.id, uuid(episodeId)))
    .limit(1)
    .catch(noRowsOnBadUuid)
  return row?.seriesId ?? null
}

/** Keyset-paged episodes whose still needs copying, replacing, or clearing. */
export async function getEpisodesNeedingArt(
  db: DbOrTx,
  options: { after?: PageCursor; limit: number; now: Date },
): Promise<EpisodeArtTarget[]> {
  const rows = await db
    .select({
      episode: cinemaEpisodes,
      stillClaim: { objectId: stillClaim.objectId },
    })
    .from(cinemaEpisodes)
    .leftJoin(
      stillClaim,
      activeClaimOn(stillClaim, cinemaEpisodes.stillObjectId),
    )
    .where(
      and(
        and(
          artSlotNeedsSync(
            cinemaEpisodes.stillPath,
            cinemaEpisodes.stillSyncedPath,
            cinemaEpisodes.stillObjectId,
            stillClaim.objectId,
          ),
          artSlotDue(
            cinemaEpisodes.stillPath,
            cinemaEpisodes.stillNextTryAt,
            cinemaEpisodes.stillGaveUpPath,
            options.now,
          ),
        ),
        options.after
          ? keysetAfterTz(
              cinemaEpisodes.createdAt,
              cinemaEpisodes.id,
              options.after,
            )
          : undefined,
      ),
    )
    .orderBy(...keysetOrder(cinemaEpisodes.createdAt, cinemaEpisodes.id))
    .limit(options.limit)

  return rows.map((row) => ({
    id: row.episode.id,
    createdAt: row.episode.createdAt,
    stillPath: row.episode.stillPath,
    stillSyncedPath: row.episode.stillSyncedPath,
    stillObjectId: row.episode.stillObjectId,
    stillClaimActive: row.stillClaim !== null,
    stillRetry: {
      failures: row.episode.stillFailures,
      nextTryAt: row.episode.stillNextTryAt,
      gaveUpPath: row.episode.stillGaveUpPath,
    },
  }))
}
