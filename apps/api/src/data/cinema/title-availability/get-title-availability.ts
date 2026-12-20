import type { TitleRef } from '#/data/cinema/title.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaSimilarTitles } from '#/db/schemas/cinema/discovery.js'
import { cinemaTitleAvailability } from '#/db/schemas/cinema/title-availability.js'
import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  lte,
  not,
  or,
  type SQL,
} from 'drizzle-orm'

import type { AvailabilityTitle } from './types.js'

// Matches availability rows for these titles, split by kind so each kind uses one IN list.
function isOneOf(titles: { kind: string; tmdbId: number }[]): SQL | undefined {
  const tmdbIdsOf = (kind: string) =>
    titles.filter((t) => t.kind === kind).map((t) => t.tmdbId)
  const movieIds = tmdbIdsOf('movie')
  const seriesIds = tmdbIdsOf('series')
  return or(
    movieIds.length > 0
      ? and(
          eq(cinemaTitleAvailability.kind, 'movie'),
          inArray(cinemaTitleAvailability.tmdbId, movieIds),
        )
      : undefined,
    seriesIds.length > 0
      ? and(
          eq(cinemaTitleAvailability.kind, 'series'),
          inArray(cinemaTitleAvailability.tmdbId, seriesIds),
        )
      : undefined,
  )
}

/** The titles among these whose last check said a source can provide them. */
export async function getAvailableTitles(
  db: DbOrTx,
  titles: AvailabilityTitle[],
): Promise<AvailabilityTitle[]> {
  if (titles.length === 0) {
    return []
  }
  return db
    .select({
      kind: cinemaTitleAvailability.kind,
      tmdbId: cinemaTitleAvailability.tmdbId,
    })
    .from(cinemaTitleAvailability)
    .where(and(eq(cinemaTitleAvailability.answer, 'yes'), isOneOf(titles)))
}

/**
 * Titles due a check, skipping any with a playable library file. Unchecked titles come first,
 * then titles similar to any of the seed library titles, then the rest, each by due time.
 */
export async function getDueTitles(
  db: DbOrTx,
  options: { now: Date; seeds: TitleRef[]; limit: number },
): Promise<AvailabilityTitle[]> {
  const playableMovie = db
    .select({ id: cinemaMovies.id })
    .from(cinemaMovies)
    .innerJoin(cinemaMediaFiles, eq(cinemaMediaFiles.movieId, cinemaMovies.id))
    .where(
      and(
        eq(cinemaTitleAvailability.kind, 'movie'),
        eq(cinemaMovies.tmdbId, cinemaTitleAvailability.tmdbId),
      ),
    )
  const playableSeries = db
    .select({ id: cinemaSeries.id })
    .from(cinemaSeries)
    .innerJoin(cinemaEpisodes, eq(cinemaEpisodes.seriesId, cinemaSeries.id))
    .innerJoin(
      cinemaMediaFiles,
      eq(cinemaMediaFiles.episodeId, cinemaEpisodes.id),
    )
    .where(
      and(
        eq(cinemaTitleAvailability.kind, 'series'),
        eq(cinemaSeries.tmdbId, cinemaTitleAvailability.tmdbId),
      ),
    )
  const seedIdsOf = (kind: TitleRef['kind']) =>
    options.seeds.filter((s) => s.kind === kind).map((s) => s.id)
  const seedMovieIds = seedIdsOf('movie')
  const seedSeriesIds = seedIdsOf('series')
  const ofSeed = or(
    seedMovieIds.length > 0
      ? inArray(cinemaSimilarTitles.movieId, seedMovieIds)
      : undefined,
    seedSeriesIds.length > 0
      ? inArray(cinemaSimilarTitles.seriesId, seedSeriesIds)
      : undefined,
  )
  const similarToSeed = ofSeed
    ? exists(
        db
          .select({ id: cinemaSimilarTitles.id })
          .from(cinemaSimilarTitles)
          .where(
            and(
              eq(cinemaSimilarTitles.kind, cinemaTitleAvailability.kind),
              eq(cinemaSimilarTitles.tmdbId, cinemaTitleAvailability.tmdbId),
              ofSeed,
            ),
          ),
      )
    : undefined
  return db
    .select({
      kind: cinemaTitleAvailability.kind,
      tmdbId: cinemaTitleAvailability.tmdbId,
    })
    .from(cinemaTitleAvailability)
    .where(
      and(
        lte(cinemaTitleAvailability.dueAt, options.now),
        not(exists(playableMovie)),
        not(exists(playableSeries)),
      ),
    )
    .orderBy(
      desc(eq(cinemaTitleAvailability.answer, 'unchecked')),
      ...(similarToSeed ? [desc(similarToSeed)] : []),
      asc(cinemaTitleAvailability.dueAt),
      asc(cinemaTitleAvailability.kind),
      asc(cinemaTitleAvailability.tmdbId),
    )
    .limit(options.limit)
}
