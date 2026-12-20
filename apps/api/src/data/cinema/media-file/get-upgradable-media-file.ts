import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  isNotNull,
  isNull,
  lt,
  not,
  or,
  sql,
} from 'drizzle-orm'

import { titleHasActiveJob } from './get-redownloadable-media-file.js'
import type { UpgradableMediaFile, UpgradableMediaFileFilter } from './types.js'

/**
 * Downloaded files stored below the upgrade preset, added after addedAfter, not checked since
 * checkedBefore, and whose title has no queued or downloading job. Never-checked files come
 * first, then the longest unchecked. Each carries the audio choice of the newest job that made it. Hand uploads have no job pointing at them and no recorded
 * quality, so they never match.
 */
export async function getUpgradableMediaFiles(
  db: DbOrTx,
  filter: UpgradableMediaFileFilter,
): Promise<UpgradableMediaFile[]> {
  const f = cinemaMediaFiles
  const job = cinemaDownloadJobs
  const madeBy = db
    .select({
      id: job.id,
      audioLanguage: job.requestedAudioLanguage,
      whenAudioMissing: job.whenAudioMissing,
    })
    .from(job)
    .where(eq(job.mediaFileId, f.id))
    .orderBy(desc(job.createdAt))
    .limit(1)
    .as('made_by')
  const rows = await db
    .select({
      file: {
        id: f.id,
        matchedPreset: f.matchedPreset,
        durationMs: f.durationMs,
      },
      movie: { tmdbId: cinemaMovies.tmdbId, title: cinemaMovies.title },
      episode: {
        seasonNumber: cinemaEpisodes.seasonNumber,
        episodeNumber: cinemaEpisodes.episodeNumber,
        title: cinemaEpisodes.title,
      },
      series: { tmdbId: cinemaSeries.tmdbId, title: cinemaSeries.title },
      // Led by a column that is never null, since Drizzle reads a null first column as no row.
      madeBy: {
        id: madeBy.id,
        audioLanguage: madeBy.audioLanguage,
        whenAudioMissing: madeBy.whenAudioMissing,
      },
    })
    .from(f)
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, f.movieId))
    .leftJoin(cinemaEpisodes, eq(cinemaEpisodes.id, f.episodeId))
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .leftJoinLateral(madeBy, sql`true`)
    .where(
      and(
        isNotNull(f.matchedPreset),
        isNotNull(f.durationMs),
        // The enum is declared best first, so a lower preset sorts greater.
        gt(f.matchedPreset, filter.upgradePreset),
        gt(f.addedAt, filter.addedAfter),
        or(
          isNull(f.upgradeCheckedAt),
          lt(f.upgradeCheckedAt, filter.checkedBefore),
        ),
        or(isNotNull(cinemaMovies.id), isNotNull(cinemaSeries.id)),
        exists(
          db
            .select({ one: sql`1` })
            .from(job)
            .where(eq(job.mediaFileId, f.id)),
        ),
        not(titleHasActiveJob(db)),
      ),
    )
    .orderBy(
      sql`${f.upgradeCheckedAt} asc nulls first`,
      asc(f.addedAt),
      asc(f.id),
    )
    .limit(filter.limit)

  return rows.flatMap<UpgradableMediaFile>(
    ({ file, movie, episode, series, madeBy }) => {
      const base = {
        mediaFileId: file.id,
        matchedPreset: file.matchedPreset!,
        durationMs: file.durationMs!,
        audioLanguage: madeBy?.audioLanguage ?? null,
        whenAudioMissing: madeBy?.whenAudioMissing ?? null,
      }
      if (movie) {
        return [
          {
            ...base,
            target: { kind: 'movie', tmdbMovieId: movie.tmdbId },
            title: movie.title,
            episodeTitle: null,
          },
        ]
      }
      if (episode && series) {
        return [
          {
            ...base,
            target: {
              kind: 'episode',
              tmdbSeriesId: series.tmdbId,
              seasonNumber: episode.seasonNumber,
              episodeNumber: episode.episodeNumber,
            },
            title: series.title,
            episodeTitle: episode.title,
          },
        ]
      }
      return []
    },
  )
}
