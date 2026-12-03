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
  asc,
  count,
  eq,
  gt,
  inArray,
  isNotNull,
  max,
  or,
  sum,
} from 'drizzle-orm'

import type { EvictionEpisode, EvictionFile } from './types.js'

interface TitleActivity {
  count: number
  lastAt: Date | null
}

const NO_ACTIVITY: TitleActivity = { count: 0, lastAt: null }

/**
 * Every stored Cinema video with the facts eviction ranking reads, or only the named file.
 * Files whose video object is already released, such as one mid-delete, are left out.
 */
export async function getEvictionFiles(
  db: DbOrTx,
  mediaFileId?: string,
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
    .where(mediaFileId ? eq(cinemaMediaFiles.id, mediaFileId) : undefined)
  if (fileRows.length === 0) {
    return []
  }

  const seriesIds = [
    ...new Set(
      fileRows.flatMap((r) => (r.episode ? [r.episode.seriesId] : [])),
    ),
  ]
  const [subtitleRows, playbackRows, progressRows, jobRows, catalogRows] =
    await Promise.all([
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
          count: count(),
          lastAt: max(cinemaPlaybackEvents.createdAt),
        })
        .from(cinemaPlaybackEvents)
        .where(isNotNull(cinemaPlaybackEvents.mediaFileId))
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
          lastRequestedAt: max(cinemaRequests.createdAt),
        })
        .from(cinemaDownloadJobs)
        .leftJoin(
          cinemaRequests,
          eq(cinemaRequests.jobId, cinemaDownloadJobs.id),
        )
        .groupBy(cinemaDownloadJobs.id),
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
  const playback = new Map(
    playbackRows.map((r) => [
      r.mediaFileId!,
      { count: r.count, lastAt: r.lastAt },
    ]),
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
  const requests = new Map<string, TitleActivity>()
  for (const { job, requestCount, lastRequestedAt } of jobRows) {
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
    const seen = requests.get(key) ?? NO_ACTIVITY
    requests.set(key, {
      count: seen.count + requestCount,
      lastAt: latest(seen.lastAt, lastRequestedAt),
    })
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
      playback: playback.get(file.id) ?? NO_ACTIVITY,
      progress: {
        lastUnfinishedAt: titleId ? (unfinishedAt.get(titleId) ?? null) : null,
        lastFinishedAt: titleId ? (finishedAt.get(titleId) ?? null) : null,
      },
      requests: (key && requests.get(key)) || NO_ACTIVITY,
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

function latest(a: Date | null, b: Date | null): Date | null {
  if (!a) return b
  if (!b) return a
  return a > b ? a : b
}
