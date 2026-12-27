import { isActiveJob } from '#/data/cinema/download-job/get-download-job.js'
import type { DownloadJobKindValue } from '#/data/cinema/download-job/types.js'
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
  eq,
  exists,
  isNotNull,
  isNull,
  lt,
  lte,
  not,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'

import type { MediaFileRow, RedownloadableMediaFile } from './types.js'

/**
 * True when the file's movie or episode has a queued or downloading job, of the given kind when
 * one is named. Use in a query that left joins the file's movie, episode, and series.
 */
export function titleHasActiveJob(
  db: DbOrTx,
  kind?: DownloadJobKindValue,
): SQL {
  const job = cinemaDownloadJobs
  return exists(
    db
      .select({ one: sql`1` })
      .from(job)
      .where(
        and(
          isActiveJob(),
          kind ? eq(job.kind, kind) : undefined,
          or(
            eq(job.tmdbMovieId, cinemaMovies.tmdbId),
            and(
              eq(job.tmdbSeriesId, cinemaSeries.tmdbId),
              eq(job.seasonNumber, cinemaEpisodes.seasonNumber),
              eq(job.episodeNumber, cinemaEpisodes.episodeNumber),
            ),
          ),
        ),
      ),
  )
}

/** What a re-download needs from a query that joins a file's movie, episode, and series. */
export const redownloadColumns = {
  file: {
    id: cinemaMediaFiles.id,
    matchedPreset: cinemaMediaFiles.matchedPreset,
    durationMs: cinemaMediaFiles.durationMs,
  },
  movie: { tmdbId: cinemaMovies.tmdbId, title: cinemaMovies.title },
  episode: {
    seasonNumber: cinemaEpisodes.seasonNumber,
    episodeNumber: cinemaEpisodes.episodeNumber,
    title: cinemaEpisodes.title,
  },
  series: { tmdbId: cinemaSeries.tmdbId, title: cinemaSeries.title },
}

/** The file to fetch again from a row of redownloadColumns, or nothing for an unmatched file. */
export function redownloadableFromRow({
  file,
  movie,
  episode,
  series,
}: {
  file: Pick<MediaFileRow, 'id' | 'matchedPreset' | 'durationMs'>
  movie: { tmdbId: number; title: string } | null
  episode: { seasonNumber: number; episodeNumber: number; title: string } | null
  series: { tmdbId: number; title: string } | null
}): RedownloadableMediaFile[] {
  const base = {
    mediaFileId: file.id,
    matchedPreset: file.matchedPreset,
    durationMs: file.durationMs,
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
}

/** Stored files whose title has a queued or downloading re-download, whatever it is for. */
export async function getMediaFilesBeingRedownloaded(
  db: DbOrTx,
): Promise<RedownloadableMediaFile[]> {
  const f = cinemaMediaFiles
  const rows = await db
    .select(redownloadColumns)
    .from(f)
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, f.movieId))
    .leftJoin(cinemaEpisodes, eq(cinemaEpisodes.id, f.episodeId))
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .where(titleHasActiveJob(db, 'redownload'))
  return rows.flatMap(redownloadableFromRow)
}

/**
 * Matched downloaded files made by a conversion rule older than ruleVersion, or before versions
 * were recorded, that are not queued or failed for their rule and whose title has no active job.
 * Oldest first, with at most limitPerShow episodes of one show and none of skipShows (TMDB series
 * IDs). A file that no download job made is left alone.
 */
export async function getRedownloadableMediaFiles(
  db: DbOrTx,
  filter: {
    ruleVersion: number
    limit: number
    limitPerShow: number
    skipShows: number[]
  },
): Promise<RedownloadableMediaFile[]> {
  const f = cinemaMediaFiles
  const job = cinemaDownloadJobs
  const old = db
    .select({
      id: f.id,
      seriesId: cinemaEpisodes.seriesId,
      placeInShow:
        sql<number>`row_number() over (partition by ${cinemaEpisodes.seriesId} order by ${f.addedAt}, ${f.id})`.as(
          'place_in_show',
        ),
    })
    .from(f)
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, f.movieId))
    .leftJoin(cinemaEpisodes, eq(cinemaEpisodes.id, f.episodeId))
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .where(
      and(
        or(
          isNull(f.conversionRuleVersion),
          lt(f.conversionRuleVersion, filter.ruleVersion),
        ),
        // A re-download of an older rule is old again; a failed or queued one waits on the user.
        // One that failed only for its copies was never tried for its rule.
        or(
          isNull(f.backfillState),
          eq(f.backfillState, 'done'),
          and(
            eq(f.backfillState, 'failed'),
            eq(f.backfillReason, 'missing_copies'),
          ),
        ),
        or(
          isNotNull(cinemaMovies.id),
          and(
            isNotNull(cinemaSeries.id),
            notInArray(cinemaSeries.tmdbId, filter.skipShows),
          ),
        ),
        exists(
          db
            .select({ one: sql`1` })
            .from(job)
            .where(eq(job.mediaFileId, f.id)),
        ),
        not(titleHasActiveJob(db)),
      ),
    )
    .as('old')
  const rows = await db
    .select(redownloadColumns)
    .from(old)
    .innerJoin(f, eq(f.id, old.id))
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, f.movieId))
    .leftJoin(cinemaEpisodes, eq(cinemaEpisodes.id, f.episodeId))
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .where(or(isNull(old.seriesId), lte(old.placeInShow, filter.limitPerShow)))
    .orderBy(asc(f.addedAt), asc(f.id))
    .limit(filter.limit)

  return rows.flatMap(redownloadableFromRow)
}
