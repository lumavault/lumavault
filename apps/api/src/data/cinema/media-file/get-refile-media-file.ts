import { isActiveJob } from '#/data/cinema/download-job/get-download-job.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, asc, eq, exists, sql } from 'drizzle-orm'

import type { RefileEpisodeRow } from './types.js'

/**
 * Every episode of every series with its original file, if it has one, in series, season and
 * episode order. Episodes without a file are listed too, because a misfiled file may belong on
 * one.
 */
export async function getEpisodesForRefile(
  db: DbOrTx,
): Promise<RefileEpisodeRow[]> {
  const f = cinemaMediaFiles
  const e = cinemaEpisodes
  const job = cinemaDownloadJobs
  const one = { one: sql`1` }
  return db
    .select({
      episode: {
        id: e.id,
        seriesId: e.seriesId,
        seasonNumber: e.seasonNumber,
        episodeNumber: e.episodeNumber,
        title: e.title,
      },
      series: { title: cinemaSeries.title },
      file: { id: f.id, filename: f.filename },
      fromJob: sql<boolean>`${exists(
        db.select(one).from(job).where(eq(job.mediaFileId, f.id)),
      )}`,
      seasonBusy: sql<boolean>`${exists(
        db
          .select(one)
          .from(job)
          .where(
            and(
              isActiveJob(),
              eq(job.tmdbSeriesId, cinemaSeries.tmdbId),
              eq(job.seasonNumber, e.seasonNumber),
            ),
          ),
      )}`,
    })
    .from(e)
    .innerJoin(cinemaSeries, eq(cinemaSeries.id, e.seriesId))
    .leftJoin(f, and(eq(f.episodeId, e.id), eq(f.kind, 'original')))
    .orderBy(asc(e.seriesId), asc(e.seasonNumber), asc(e.episodeNumber))
}
