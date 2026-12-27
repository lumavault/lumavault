import type { DownloadTarget } from '#/data/cinema/download-job/types.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { and, desc, eq } from 'drizzle-orm'

import type { StoredCopyQuality } from './types.js'

/**
 * The preset and runtime of the file stored for a movie or episode named by TMDB IDs, the newest
 * when it has several. Null when the library holds no file for it.
 */
export async function getMediaFileQualityByTarget(
  db: DbOrTx,
  target: DownloadTarget,
): Promise<StoredCopyQuality | null> {
  const f = cinemaMediaFiles
  const quality = { matchedPreset: f.matchedPreset, durationMs: f.durationMs }
  const [row] =
    target.kind === 'movie'
      ? await db
          .select(quality)
          .from(f)
          .innerJoin(cinemaMovies, eq(cinemaMovies.id, f.movieId))
          .where(eq(cinemaMovies.tmdbId, target.tmdbMovieId))
          .orderBy(desc(f.addedAt))
          .limit(1)
      : await db
          .select(quality)
          .from(f)
          .innerJoin(cinemaEpisodes, eq(cinemaEpisodes.id, f.episodeId))
          .innerJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
          .where(
            and(
              eq(cinemaSeries.tmdbId, target.tmdbSeriesId),
              eq(cinemaEpisodes.seasonNumber, target.seasonNumber),
              eq(cinemaEpisodes.episodeNumber, target.episodeNumber),
            ),
          )
          .orderBy(desc(f.addedAt))
          .limit(1)
  return row ?? null
}
