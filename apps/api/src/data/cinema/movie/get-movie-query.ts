import type { WatchProgressRow } from '#/data/cinema/watch-progress/types.js'
import { activeClaimOn, asDate } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaMediaFiles,
  cinemaMovies,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { and, eq, isNotNull, sql } from 'drizzle-orm'
import { alias, type SelectedFields } from 'drizzle-orm/pg-core'

import type { CatalogMovie, PlayableMovie } from './types.js'

export const posterClaim = alias(iamObjectClaims, 'movie_poster_claim')
export const backdropClaim = alias(iamObjectClaims, 'movie_backdrop_claim')
export const backdropFullClaim = alias(
  iamObjectClaims,
  'movie_backdrop_full_claim',
)

function playableMovieFiles(db: DbOrTx) {
  return db
    .select({
      movieId: cinemaMediaFiles.movieId,
      addedAt: sql<Date | string>`max(${cinemaMediaFiles.addedAt})`.as(
        'movie_added_at',
      ),
    })
    .from(cinemaMediaFiles)
    .where(isNotNull(cinemaMediaFiles.movieId))
    .groupBy(cinemaMediaFiles.movieId)
    .as('movie_files')
}

interface MovieQueryRow {
  movie: typeof cinemaMovies.$inferSelect
  posterObjectId: string | null
  backdropObjectId: string | null
  backdropFullObjectId: string | null
  addedAt: Date | string | null
  progress: WatchProgressRow | null
}

export function toCatalogMovie(row: MovieQueryRow): CatalogMovie {
  return {
    id: row.movie.id,
    tmdbId: row.movie.tmdbId,
    title: row.movie.title,
    overview: row.movie.overview,
    releaseYear: row.movie.releaseYear,
    runtimeMinutes: row.movie.runtimeMinutes,
    ageRating: row.movie.ageRating,
    tmdbScore: row.movie.tmdbScore,
    posterObjectId: row.posterObjectId,
    backdropObjectId: row.backdropObjectId,
    backdropFullObjectId: row.backdropFullObjectId,
    createdAt: row.movie.createdAt,
    addedAt: row.addedAt === null ? null : asDate(row.addedAt),
    progress: row.progress,
  }
}

// Narrows rows from a query filtered on hasMovieFile to playable movies.
export function toPlayableMovies(rows: MovieQueryRow[]): PlayableMovie[] {
  return rows.flatMap((row) => {
    const movie = toCatalogMovie(row)
    return movie.addedAt ? [{ ...movie, addedAt: movie.addedAt }] : []
  })
}

// Catalog movies left joined to their files; library reads add hasFile so movies with no file stay hidden.
// Extra fields are selected beside the card columns, for reads that join more tables.
export function getMovieQuery<E extends SelectedFields = Record<never, never>>(
  db: DbOrTx,
  userId: string,
  extra?: E,
) {
  const movieFiles = playableMovieFiles(db)
  const query = db
    .select({
      ...(extra as E),
      movie: cinemaMovies,
      posterObjectId: posterClaim.objectId,
      backdropObjectId: backdropClaim.objectId,
      backdropFullObjectId: backdropFullClaim.objectId,
      addedAt: movieFiles.addedAt,
      progress: cinemaWatchProgress,
    })
    .from(cinemaMovies)
    .leftJoin(movieFiles, eq(movieFiles.movieId, cinemaMovies.id))
    .leftJoin(
      cinemaWatchProgress,
      and(
        eq(cinemaWatchProgress.movieId, cinemaMovies.id),
        eq(cinemaWatchProgress.userId, userId),
      ),
    )
    .leftJoin(
      posterClaim,
      activeClaimOn(posterClaim, cinemaMovies.posterObjectId),
    )
    .leftJoin(
      backdropClaim,
      activeClaimOn(backdropClaim, cinemaMovies.backdropObjectId),
    )
    // A full copy from an older backdrop path would swap a different picture in over the
    // current one, so it only counts once it matches the smaller copy.
    .leftJoin(
      backdropFullClaim,
      and(
        activeClaimOn(backdropFullClaim, cinemaMovies.backdropFullObjectId),
        eq(
          cinemaMovies.backdropFullSyncedPath,
          cinemaMovies.backdropSyncedPath,
        ),
      ),
    )
  return { query, movieFiles, hasFile: isNotNull(movieFiles.movieId) }
}
