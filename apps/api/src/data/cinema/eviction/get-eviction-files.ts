import { activeClaimOn, big } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaSubtitleTracks,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import { cinemaPlaybackEvents } from '#/db/schemas/cinema/storage.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import {
  and,
  asc,
  count,
  countDistinct,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  max,
  or,
  sum,
} from 'drizzle-orm'

import type { EvictionEpisode, EvictionFile } from './types.js'

/**
 * Every stored Cinema video with the facts eviction ranking reads. Plays, viewers, and requests
 * count only activity at or after activitySince; requesters include every request on the title.
 * Files whose video object is already released, such as one mid-delete, are left out.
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
      videoBytes: iamObjectClaims.bytes,
      movie: { tmdbId: cinemaMovies.tmdbId, title: cinemaMovies.title },
      episode: {
        seriesId: cinemaEpisodes.seriesId,
        seasonNumber: cinemaEpisodes.seasonNumber,
        episodeNumber: cinemaEpisodes.episodeNumber,
      },
      series: { tmdbId: cinemaSeries.tmdbId, title: cinemaSeries.title },
    })
    .from(cinemaMediaFiles)
    .innerJoin(
      iamObjectClaims,
      activeClaimOn(iamObjectClaims, cinemaMediaFiles.objectId),
    )
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, cinemaMediaFiles.movieId))
    .leftJoin(cinemaEpisodes, eq(cinemaEpisodes.id, cinemaMediaFiles.episodeId))
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
  if (fileRows.length === 0) {
    return []
  }

  const seriesIds = [
    ...new Set(
      fileRows.flatMap((r) => (r.episode ? [r.episode.seriesId] : [])),
    ),
  ]
  const [
    subtitleRows,
    lastPlaybackRows,
    recentPlaybackRows,
    progressRows,
    jobRows,
    requesterRows,
    catalogRows,
  ] = await Promise.all([
    db
      .select({
        mediaFileId: cinemaSubtitleTracks.mediaFileId,
        bytes: sum(iamObjectClaims.bytes),
      })
      .from(cinemaSubtitleTracks)
      .innerJoin(
        iamObjectClaims,
        activeClaimOn(iamObjectClaims, cinemaSubtitleTracks.objectId),
      )
      .groupBy(cinemaSubtitleTracks.mediaFileId),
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
  ])

  const subtitleBytes = new Map(
    subtitleRows.map((r) => [r.mediaFileId, BigInt(r.bytes ?? '0')]),
  )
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

  return fileRows.map(({ file, videoBytes, movie, episode, series }) => {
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
      sizeBytes: videoBytes + (subtitleBytes.get(file.id) ?? 0n),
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
      episode: evictionEpisode,
    }
  })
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
