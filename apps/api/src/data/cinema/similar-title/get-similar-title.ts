import {
  backdropClaim as movieBackdropClaim,
  posterClaim as moviePosterClaim,
} from '#/data/cinema/movie/get-movie-query.js'
import {
  backdropClaim as seriesBackdropClaim,
  posterClaim as seriesPosterClaim,
} from '#/data/cinema/series/get-series-query.js'
import {
  belongsToTitle,
  type TitleKind,
  type TitleRef,
} from '#/data/cinema/title.js'
import { activeClaimOn } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaSimilarTitles } from '#/db/schemas/cinema/discovery.js'
import { and, asc, eq, inArray } from 'drizzle-orm'

import type {
  SimilarTitle,
  SimilarTitleBasics,
  SimilarTitleWithArt,
} from './types.js'

interface LibraryArt {
  id: string
  tmdbId: number
  posterObjectId: string | null
  backdropObjectId: string | null
}

// Playable library movies among these TMDB IDs, with their active art.
async function getPlayableMovieArt(
  db: DbOrTx,
  tmdbIds: number[],
): Promise<LibraryArt[]> {
  if (tmdbIds.length === 0) {
    return []
  }
  return db
    .selectDistinct({
      id: cinemaMovies.id,
      tmdbId: cinemaMovies.tmdbId,
      posterObjectId: moviePosterClaim.objectId,
      backdropObjectId: movieBackdropClaim.objectId,
    })
    .from(cinemaMovies)
    .innerJoin(cinemaMediaFiles, eq(cinemaMediaFiles.movieId, cinemaMovies.id))
    .leftJoin(
      moviePosterClaim,
      activeClaimOn(moviePosterClaim, cinemaMovies.posterObjectId),
    )
    .leftJoin(
      movieBackdropClaim,
      activeClaimOn(movieBackdropClaim, cinemaMovies.backdropObjectId),
    )
    .where(inArray(cinemaMovies.tmdbId, tmdbIds))
}

// Library series among these TMDB IDs with at least one playable episode, with their active art.
async function getPlayableSeriesArt(
  db: DbOrTx,
  tmdbIds: number[],
): Promise<LibraryArt[]> {
  if (tmdbIds.length === 0) {
    return []
  }
  return db
    .selectDistinct({
      id: cinemaSeries.id,
      tmdbId: cinemaSeries.tmdbId,
      posterObjectId: seriesPosterClaim.objectId,
      backdropObjectId: seriesBackdropClaim.objectId,
    })
    .from(cinemaSeries)
    .innerJoin(cinemaEpisodes, eq(cinemaEpisodes.seriesId, cinemaSeries.id))
    .innerJoin(
      cinemaMediaFiles,
      eq(cinemaMediaFiles.episodeId, cinemaEpisodes.id),
    )
    .leftJoin(
      seriesPosterClaim,
      activeClaimOn(seriesPosterClaim, cinemaSeries.posterObjectId),
    )
    .leftJoin(
      seriesBackdropClaim,
      activeClaimOn(seriesBackdropClaim, cinemaSeries.backdropObjectId),
    )
    .where(inArray(cinemaSeries.tmdbId, tmdbIds))
}

/**
 * A title's similar titles in display order. One whose kind and TMDB ID match a library title
 * with a playable file carries that title's ID and active art.
 */
export async function getSimilarTitles(
  db: DbOrTx,
  title: TitleRef,
): Promise<SimilarTitleWithArt[]> {
  const rows = await db
    .select({
      kind: cinemaSimilarTitles.kind,
      tmdbId: cinemaSimilarTitles.tmdbId,
      title: cinemaSimilarTitles.title,
      year: cinemaSimilarTitles.year,
      overview: cinemaSimilarTitles.overview,
      posterPath: cinemaSimilarTitles.posterPath,
      backdropPath: cinemaSimilarTitles.backdropPath,
    })
    .from(cinemaSimilarTitles)
    .where(belongsToTitle(cinemaSimilarTitles, title))
    .orderBy(asc(cinemaSimilarTitles.position))
  const tmdbIdsOf = (kind: SimilarTitle['kind']) =>
    rows.filter((r) => r.kind === kind).map((r) => r.tmdbId)
  const [movies, series] = await Promise.all([
    getPlayableMovieArt(db, tmdbIdsOf('movie')),
    getPlayableSeriesArt(db, tmdbIdsOf('series')),
  ])
  const byKey = new Map([
    ...movies.map((m) => [`movie:${m.tmdbId}`, m] as const),
    ...series.map((s) => [`series:${s.tmdbId}`, s] as const),
  ])
  return rows.map((row) => {
    const library = byKey.get(`${row.kind}:${row.tmdbId}`)
    return {
      ...row,
      libraryId: library?.id ?? null,
      posterObjectId: library?.posterObjectId ?? null,
      backdropObjectId: library?.backdropObjectId ?? null,
    }
  })
}

/**
 * The basics of a title as some library title stores it among its similar titles, or null when
 * none does. Several may store it; they come from the same TMDB data, so any one serves.
 */
export async function getStoredSimilarTitleBasics(
  db: DbOrTx,
  kind: TitleKind,
  tmdbId: number,
): Promise<SimilarTitleBasics | null> {
  const [row] = await db
    .select({
      title: cinemaSimilarTitles.title,
      year: cinemaSimilarTitles.year,
      overview: cinemaSimilarTitles.overview,
      posterPath: cinemaSimilarTitles.posterPath,
      backdropPath: cinemaSimilarTitles.backdropPath,
    })
    .from(cinemaSimilarTitles)
    .where(
      and(
        eq(cinemaSimilarTitles.kind, kind),
        eq(cinemaSimilarTitles.tmdbId, tmdbId),
      ),
    )
    .orderBy(asc(cinemaSimilarTitles.id))
    .limit(1)
  return row ?? null
}
