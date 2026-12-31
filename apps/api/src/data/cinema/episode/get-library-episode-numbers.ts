import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { eq } from 'drizzle-orm'

/** Season and episode numbers of a series' episodes that have a file, by the series' TMDB ID. */
export async function getLibraryEpisodeNumbers(
  db: DbOrTx,
  tmdbSeriesId: number,
): Promise<{ seasonNumber: number; episodeNumber: number }[]> {
  return db
    .selectDistinct({
      seasonNumber: cinemaEpisodes.seasonNumber,
      episodeNumber: cinemaEpisodes.episodeNumber,
    })
    .from(cinemaSeries)
    .innerJoin(cinemaEpisodes, eq(cinemaEpisodes.seriesId, cinemaSeries.id))
    .innerJoin(
      cinemaMediaFiles,
      eq(cinemaMediaFiles.episodeId, cinemaEpisodes.id),
    )
    .where(eq(cinemaSeries.tmdbId, tmdbSeriesId))
}
