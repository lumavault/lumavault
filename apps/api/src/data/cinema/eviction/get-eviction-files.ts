import { SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { hasUserRole, isHouseholdRole } from '#/auth/role-checks.js'
import { mediaFileObjects } from '#/data/cinema/media-file/get-media-file-objects.js'
import {
  myListMovieJoin,
  myListSeriesJoin,
} from '#/data/cinema/my-list/get-my-list.js'
import { big } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { member, user } from '#/db/schemas/auth.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { cinemaMyList } from '#/db/schemas/cinema/discovery.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import { cinemaPlaybackEvents } from '#/db/schemas/cinema/storage.js'
import { iamHouseholds, iamObjectClaims } from '#/db/schemas/iam.js'
import { MY_LIST_SAVES_PER_VIEWER } from '#/workers/cinema-sources-eviction/constants.js'
import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  max,
  or,
  sql,
  sum,
} from 'drizzle-orm'

import type { EvictionEpisode, EvictionFile } from './types.js'

/**
 * Every stored Cinema video with the facts eviction ranking reads. Plays, viewers, and requests
 * count only activity at or after activitySince; requesters include every request on the title.
 * My List savers count saves at or after activitySince, by viewers who have Cinema access now.
 * A file is listed while any of its video objects, the MP4 or the HLS video, has an active
 * claim, and its size adds up every object it owns that is still claimed. Files with no active
 * video object, such as one mid-delete, are left out.
 */
export async function getEvictionFiles(
  db: DbOrTx,
  activitySince: Date,
): Promise<EvictionFile[]> {
  const fileRows = await db
    .select({
      file: {
        id: cinemaMediaFiles.id,
        objectId: cinemaMediaFiles.objectId,
        movieId: cinemaMediaFiles.movieId,
        episodeId: cinemaMediaFiles.episodeId,
        filename: cinemaMediaFiles.filename,
        addedAt: cinemaMediaFiles.addedAt,
      },
      movie: { tmdbId: cinemaMovies.tmdbId, title: cinemaMovies.title },
      episode: {
        seriesId: cinemaEpisodes.seriesId,
        seasonNumber: cinemaEpisodes.seasonNumber,
        episodeNumber: cinemaEpisodes.episodeNumber,
      },
      series: { tmdbId: cinemaSeries.tmdbId, title: cinemaSeries.title },
    })
    .from(cinemaMediaFiles)
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, cinemaMediaFiles.movieId))
    .leftJoin(cinemaEpisodes, eq(cinemaEpisodes.id, cinemaMediaFiles.episodeId))
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
  const objects = mediaFileObjects(db)
  const objectRows = await db
    .select({
      mediaFileId: objects.mediaFileId,
      bytes: sum(iamObjectClaims.bytes),
      hasVideo: sql<boolean>`bool_or(${objects.isVideo})`,
    })
    .from(objects)
    .innerJoin(
      iamObjectClaims,
      and(
        eq(iamObjectClaims.objectId, objects.objectId),
        isNull(iamObjectClaims.releasedAt),
      ),
    )
    .groupBy(objects.mediaFileId)
  const sizes = new Map(
    objectRows.flatMap((r) =>
      r.hasVideo ? [[r.mediaFileId, BigInt(r.bytes ?? '0')] as const] : [],
    ),
  )
  const files = fileRows.filter((r) => sizes.has(r.file.id))
  if (files.length === 0) {
    return []
  }

  const seriesIds = [
    ...new Set(files.flatMap((r) => (r.episode ? [r.episode.seriesId] : []))),
  ]
  const [
    lastPlaybackRows,
    recentPlaybackRows,
    progressRows,
    jobRows,
    requesterRows,
    catalogRows,
    myListSavers,
  ] = await Promise.all([
    db
      .select({
        mediaFileId: cinemaPlaybackEvents.mediaFileId,
        lastAt: max(cinemaPlaybackEvents.createdAt),
      })
      .from(cinemaPlaybackEvents)
      .where(isNotNull(cinemaPlaybackEvents.mediaFileId))
      .groupBy(cinemaPlaybackEvents.mediaFileId),
    db
      .select({
        mediaFileId: cinemaPlaybackEvents.mediaFileId,
        plays: count(),
        viewers: countDistinct(cinemaPlaybackEvents.userId),
      })
      .from(cinemaPlaybackEvents)
      .where(
        and(
          isNotNull(cinemaPlaybackEvents.mediaFileId),
          gte(cinemaPlaybackEvents.createdAt, activitySince),
        ),
      )
      .groupBy(cinemaPlaybackEvents.mediaFileId),
    db
      .select({
        movieId: cinemaWatchProgress.movieId,
        episodeId: cinemaWatchProgress.episodeId,
        finished: cinemaWatchProgress.finished,
        lastAt: max(cinemaWatchProgress.updatedAt),
      })
      .from(cinemaWatchProgress)
      .where(
        or(
          eq(cinemaWatchProgress.finished, true),
          gt(cinemaWatchProgress.positionMs, big(0n)),
        ),
      )
      .groupBy(
        cinemaWatchProgress.movieId,
        cinemaWatchProgress.episodeId,
        cinemaWatchProgress.finished,
      ),
    db
      .select({
        job: {
          tmdbMovieId: cinemaDownloadJobs.tmdbMovieId,
          tmdbSeriesId: cinemaDownloadJobs.tmdbSeriesId,
          seasonNumber: cinemaDownloadJobs.seasonNumber,
          episodeNumber: cinemaDownloadJobs.episodeNumber,
          status: cinemaDownloadJobs.status,
          mediaFileId: cinemaDownloadJobs.mediaFileId,
        },
        requestCount: count(cinemaRequests.id),
      })
      .from(cinemaDownloadJobs)
      .leftJoin(
        cinemaRequests,
        and(
          eq(cinemaRequests.jobId, cinemaDownloadJobs.id),
          gte(cinemaRequests.createdAt, activitySince),
        ),
      )
      .groupBy(cinemaDownloadJobs.id),
    db
      .selectDistinct({
        job: {
          tmdbMovieId: cinemaDownloadJobs.tmdbMovieId,
          tmdbSeriesId: cinemaDownloadJobs.tmdbSeriesId,
          seasonNumber: cinemaDownloadJobs.seasonNumber,
          episodeNumber: cinemaDownloadJobs.episodeNumber,
        },
        userId: cinemaRequests.userId,
      })
      .from(cinemaRequests)
      .innerJoin(
        cinemaDownloadJobs,
        eq(cinemaDownloadJobs.id, cinemaRequests.jobId),
      ),
    seriesIds.length === 0
      ? Promise.resolve([])
      : db
          .select({
            id: cinemaEpisodes.id,
            seriesId: cinemaEpisodes.seriesId,
            seasonNumber: cinemaEpisodes.seasonNumber,
          })
          .from(cinemaEpisodes)
          .where(inArray(cinemaEpisodes.seriesId, seriesIds))
          .orderBy(
            asc(cinemaEpisodes.seasonNumber),
            asc(cinemaEpisodes.episodeNumber),
          ),
    getMyListSavers(db, activitySince),
  ])

  const lastPlayedAt = new Map(
    lastPlaybackRows.map((r) => [r.mediaFileId!, r.lastAt]),
  )
  const recentPlayback = new Map(
    recentPlaybackRows.map((r) => [r.mediaFileId!, r]),
  )

  const unfinishedAt = new Map<string, Date>()
  const finishedAt = new Map<string, Date>()
  for (const r of progressRows) {
    const titleId = (r.movieId ?? r.episodeId)!
    if (r.lastAt) {
      ;(r.finished ? finishedAt : unfinishedAt).set(titleId, r.lastAt)
    }
  }

  const downloadedFileIds = new Set<string>()
  const activeTitles = new Set<string>()
  const requests = new Map<string, number>()
  for (const { job, requestCount } of jobRows) {
    const key = titleKey(
      job.tmdbMovieId,
      job.tmdbSeriesId,
      job.seasonNumber,
      job.episodeNumber,
    )
    if (job.mediaFileId) {
      downloadedFileIds.add(job.mediaFileId)
    }
    if (job.status === 'queued' || job.status === 'downloading') {
      activeTitles.add(key)
    }
    requests.set(key, (requests.get(key) ?? 0) + requestCount)
  }

  const requesters = new Map<string, Set<string>>()
  for (const { job, userId } of requesterRows) {
    const key = titleKey(
      job.tmdbMovieId,
      job.tmdbSeriesId,
      job.seasonNumber,
      job.episodeNumber,
    )
    const ids = requesters.get(key) ?? new Set<string>()
    ids.add(userId)
    requesters.set(key, ids)
  }

  const lowestRegularSeason = new Map<string, number>()
  const previousEpisodeId = new Map<string, string>()
  let previous: (typeof catalogRows)[number] | undefined
  for (const ep of catalogRows) {
    if (ep.seasonNumber > 0 && !lowestRegularSeason.has(ep.seriesId)) {
      lowestRegularSeason.set(ep.seriesId, ep.seasonNumber)
    }
    if (previous?.seriesId === ep.seriesId) {
      previousEpisodeId.set(ep.id, previous.id)
    }
    previous = ep
  }

  // A movie or series, the unit My List saves and splits its points over.
  const savedTitleKey = (r: (typeof files)[number]) =>
    r.movie
      ? myListKey('movie', r.movie.tmdbId)
      : r.series
        ? myListKey('series', r.series.tmdbId)
        : null
  const titleBytes = new Map<string, bigint>()
  for (const r of files) {
    const id = savedTitleKey(r)
    if (id) {
      titleBytes.set(id, (titleBytes.get(id) ?? 0n) + sizes.get(r.file.id)!)
    }
  }

  return files.map((row) => {
    const { file, movie, episode, series } = row
    const savedId = savedTitleKey(row)
    const titleId = file.movieId ?? file.episodeId
    const key =
      movie || (episode && series)
        ? titleKey(
            movie?.tmdbId ?? null,
            series?.tmdbId ?? null,
            episode?.seasonNumber ?? null,
            episode?.episodeNumber ?? null,
          )
        : null
    let evictionEpisode: EvictionEpisode | null = null
    if (episode && file.episodeId) {
      const previousId = previousEpisodeId.get(file.episodeId)
      evictionEpisode = {
        ...episode,
        seriesTitle: series?.title ?? '',
        lowestRegularSeasonNumber:
          lowestRegularSeason.get(episode.seriesId) ?? null,
        previousEpisodeLastFinishedAt: previousId
          ? (finishedAt.get(previousId) ?? null)
          : null,
      }
    }
    return {
      mediaFileId: file.id,
      objectId: file.objectId,
      movieId: file.movieId,
      episodeId: file.episodeId,
      filename: file.filename,
      movieTitle: movie?.title ?? null,
      sizeBytes: sizes.get(file.id)!,
      addedAt: file.addedAt,
      downloaded: downloadedFileIds.has(file.id),
      hasActiveJob: key !== null && activeTitles.has(key),
      playback: {
        lastAt: lastPlayedAt.get(file.id) ?? null,
        plays: recentPlayback.get(file.id)?.plays ?? 0,
        viewers: recentPlayback.get(file.id)?.viewers ?? 0,
      },
      progress: {
        lastUnfinishedAt: titleId ? (unfinishedAt.get(titleId) ?? null) : null,
        lastFinishedAt: titleId ? (finishedAt.get(titleId) ?? null) : null,
      },
      requests: (key && requests.get(key)) || 0,
      requesterIds: [...((key && requesters.get(key)) || [])],
      myList: {
        savers: (savedId && myListSavers.get(savedId)) || 0,
        titleSizeBytes: (savedId && titleBytes.get(savedId)) || 0n,
      },
      episode: evictionEpisode,
    }
  })
}

// My List saves and files meet on kind and TMDB ID.
function myListKey(kind: 'movie' | 'series', tmdbId: number): string {
  return `${kind}:${tmdbId}`
}

/**
 * How many viewers saved each library movie or series to My List at or after since, keyed by
 * kind and TMDB ID. Only each viewer's newest library saves count, so saves of titles outside the
 * library never push one out, and only viewers who pass the Cinema access check now: a
 * Super-Admin, or a member of a household with Cinema turned on.
 */
async function getMyListSavers(
  db: DbOrTx,
  since: Date,
): Promise<Map<string, number>> {
  const rows = await db
    .select({
      save: {
        id: cinemaMyList.id,
        userId: cinemaMyList.userId,
        kind: cinemaMyList.kind,
        tmdbId: cinemaMyList.tmdbId,
      },
      userRole: user.role,
      memberRole: member.role,
      enabledApps: iamHouseholds.enabledApps,
    })
    .from(cinemaMyList)
    .innerJoin(user, eq(user.id, cinemaMyList.userId))
    .leftJoin(cinemaMovies, myListMovieJoin)
    .leftJoin(cinemaSeries, myListSeriesJoin)
    .leftJoin(member, eq(member.userId, cinemaMyList.userId))
    .leftJoin(
      iamHouseholds,
      eq(iamHouseholds.householdId, member.organizationId),
    )
    .where(
      and(
        gte(cinemaMyList.addedAt, since),
        or(isNotNull(cinemaMovies.id), isNotNull(cinemaSeries.id)),
      ),
    )
    .orderBy(
      asc(cinemaMyList.userId),
      desc(cinemaMyList.addedAt),
      desc(cinemaMyList.id),
    )

  // Saves before since are older than every save loaded, so capping only the loaded ones
  // keeps the same saves as capping all of them.
  const savers = new Map<string, number>()
  const seenSaves = new Set<string>()
  const savesPerViewer = new Map<string, number>()
  for (const { save, userRole, memberRole, enabledApps } of rows) {
    const hasAccess =
      hasUserRole(userRole, SUPER_ADMIN_ROLE) ||
      (memberRole !== null &&
        isHouseholdRole(memberRole) &&
        (enabledApps ?? []).includes('cinema'))
    if (!hasAccess || seenSaves.has(save.id)) continue
    seenSaves.add(save.id)
    const saves = (savesPerViewer.get(save.userId) ?? 0) + 1
    savesPerViewer.set(save.userId, saves)
    if (saves > MY_LIST_SAVES_PER_VIEWER) continue
    const key = myListKey(save.kind, save.tmdbId)
    savers.set(key, (savers.get(key) ?? 0) + 1)
  }
  return savers
}

// Jobs name titles by TMDB IDs, so files and jobs meet on this key.
function titleKey(
  tmdbMovieId: number | null,
  tmdbSeriesId: number | null,
  seasonNumber: number | null,
  episodeNumber: number | null,
): string {
  return tmdbMovieId !== null
    ? `movie:${tmdbMovieId}`
    : `episode:${tmdbSeriesId}:${seasonNumber}:${episodeNumber}`
}
