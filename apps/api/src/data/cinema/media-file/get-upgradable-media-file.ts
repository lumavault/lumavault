import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { cinemaTitleAudio } from '#/db/schemas/cinema/title-audio.js'
import {
  and,
  asc,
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
 * Downloaded files that may be searched again: ones below the upgrade preset added after
 * addedAfter, and any added, or whose title's audio language was set, after audioAfter. Leaves
 * out files checked since both checkedBefore and the language was set, and files whose title has
 * a queued or downloading job. Never-checked files come first, then the longest unchecked. Hand
 * uploads have no job pointing at them and no recorded quality, so they never match.
 */
export async function getUpgradableMediaFiles(
  db: DbOrTx,
  filter: UpgradableMediaFileFilter,
): Promise<UpgradableMediaFile[]> {
  const f = cinemaMediaFiles
  const job = cinemaDownloadJobs
  const audio = cinemaTitleAudio
  const rows = await db
    .select({
      file: {
        id: f.id,
        matchedPreset: f.matchedPreset,
        durationMs: f.durationMs,
        addedAt: f.addedAt,
        upgradeCheckedAt: f.upgradeCheckedAt,
      },
      mainAudio: { language: audio.language, setAt: audio.setAt },
      movie: {
        tmdbId: cinemaMovies.tmdbId,
        title: cinemaMovies.title,
        originalLanguage: cinemaMovies.originalLanguage,
      },
      episode: {
        seasonNumber: cinemaEpisodes.seasonNumber,
        episodeNumber: cinemaEpisodes.episodeNumber,
        title: cinemaEpisodes.title,
      },
      series: {
        tmdbId: cinemaSeries.tmdbId,
        title: cinemaSeries.title,
        originalLanguage: cinemaSeries.originalLanguage,
      },
    })
    .from(f)
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, f.movieId))
    .leftJoin(cinemaEpisodes, eq(cinemaEpisodes.id, f.episodeId))
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .leftJoin(
      audio,
      or(
        and(eq(audio.kind, 'movie'), eq(audio.tmdbId, cinemaMovies.tmdbId)),
        and(eq(audio.kind, 'series'), eq(audio.tmdbId, cinemaSeries.tmdbId)),
      ),
    )
    .where(
      and(
        isNotNull(f.matchedPreset),
        isNotNull(f.durationMs),
        or(
          and(
            // The enum is declared best first, so a lower preset sorts greater.
            gt(f.matchedPreset, filter.upgradePreset),
            gt(f.addedAt, filter.addedAfter),
          ),
          gt(f.addedAt, filter.audioAfter),
          gt(audio.setAt, filter.audioAfter),
        ),
        or(
          isNull(f.upgradeCheckedAt),
          lt(f.upgradeCheckedAt, filter.checkedBefore),
          lt(f.upgradeCheckedAt, audio.setAt),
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

  return rows.flatMap<UpgradableMediaFile>(
    ({ file, mainAudio, movie, episode, series }) => {
      const base = {
        mediaFileId: file.id,
        matchedPreset: file.matchedPreset!,
        durationMs: file.durationMs!,
        addedAt: file.addedAt,
        upgradeCheckedAt: file.upgradeCheckedAt,
        mainAudio,
        originalLanguage: (movie ?? series)?.originalLanguage ?? null,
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
