import type { WatchProgressTarget } from '#/data/cinema/watch-progress/types.js'
import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaTitleAudio } from '#/db/schemas/cinema/title-audio.js'
import { and, eq, inArray, or } from 'drizzle-orm'

import { tmdbIdsByKind } from './audio-title.js'
import type { AudioTitle, TitleAudioRow } from './types.js'

/** A title's saved main audio language, or null when it uses its original language. */
export async function getTitleAudio(
  db: DbOrTx,
  title: AudioTitle,
): Promise<TitleAudioRow | null> {
  const [row] = await db
    .select()
    .from(cinemaTitleAudio)
    .where(
      and(
        eq(cinemaTitleAudio.kind, title.kind),
        eq(cinemaTitleAudio.tmdbId, title.tmdbId),
      ),
    )
    .limit(1)
  return row ?? null
}

/**
 * The main audio language saved for a library movie, or for the series of a library episode, or
 * null when none is saved.
 */
export async function getMainAudioLanguage(
  db: DbOrTx,
  target: WatchProgressTarget,
): Promise<string | null> {
  const saved = db
    .select({ language: cinemaTitleAudio.language })
    .from(cinemaTitleAudio)
  const query =
    target.kind === 'movie'
      ? saved
          .innerJoin(
            cinemaMovies,
            eq(cinemaMovies.tmdbId, cinemaTitleAudio.tmdbId),
          )
          .where(
            and(
              eq(cinemaTitleAudio.kind, 'movie'),
              eq(cinemaMovies.id, uuid(target.id)),
            ),
          )
      : saved
          .innerJoin(
            cinemaSeries,
            eq(cinemaSeries.tmdbId, cinemaTitleAudio.tmdbId),
          )
          .innerJoin(
            cinemaEpisodes,
            eq(cinemaEpisodes.seriesId, cinemaSeries.id),
          )
          .where(
            and(
              eq(cinemaTitleAudio.kind, 'series'),
              eq(cinemaEpisodes.id, uuid(target.id)),
            ),
          )
  const [row] = await query.catch(noRowsOnBadUuid)
  return row?.language ?? null
}

/** The saved main audio languages of the given titles, leaving out titles with none saved. */
export async function getTitleAudios(
  db: DbOrTx,
  titles: readonly AudioTitle[],
): Promise<TitleAudioRow[]> {
  const { movieIds, seriesIds } = tmdbIdsByKind(titles)
  return db
    .select()
    .from(cinemaTitleAudio)
    .where(
      or(
        and(
          eq(cinemaTitleAudio.kind, 'movie'),
          inArray(cinemaTitleAudio.tmdbId, movieIds),
        ),
        and(
          eq(cinemaTitleAudio.kind, 'series'),
          inArray(cinemaTitleAudio.tmdbId, seriesIds),
        ),
      ),
    )
}
