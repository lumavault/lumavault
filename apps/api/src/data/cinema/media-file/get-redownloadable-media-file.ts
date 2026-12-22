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
  desc,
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

import type { RedownloadableMediaFile } from './types.js'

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

/**
 * Matched downloaded files made by a conversion rule older than ruleVersion, or before versions
 * were recorded, that are not queued or failed in the backfill and whose title has no active job.
 * Oldest first, with at most limitPerShow episodes of one show and none of skipShows (TMDB series
 * IDs). Files added with the ingest tool have no job and are left alone. Each carries the audio
 * choice of the newest job that made it.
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
        or(isNull(f.backfillState), eq(f.backfillState, 'done')),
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
      madeBy: {
        id: madeBy.id,
        audioLanguage: madeBy.audioLanguage,
        whenAudioMissing: madeBy.whenAudioMissing,
      },
    })
    .from(old)
    .innerJoin(f, eq(f.id, old.id))
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, f.movieId))
    .leftJoin(cinemaEpisodes, eq(cinemaEpisodes.id, f.episodeId))
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .innerJoinLateral(madeBy, sql`true`)
    .where(or(isNull(old.seriesId), lte(old.placeInShow, filter.limitPerShow)))
    .orderBy(asc(f.addedAt), asc(f.id))
    .limit(filter.limit)

  return rows.flatMap<RedownloadableMediaFile>(
    ({ file, movie, episode, series, madeBy }) => {
      const base = {
        mediaFileId: file.id,
        matchedPreset: file.matchedPreset,
        durationMs: file.durationMs,
        audioLanguage: madeBy.audioLanguage,
        whenAudioMissing: madeBy.whenAudioMissing,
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
