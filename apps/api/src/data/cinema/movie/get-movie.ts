import { artSlotDue, artSlotNeedsSync } from '#/data/cinema/art.js'
import {
  activeClaimOn,
  keysetAfterTz,
  keysetOrder,
  uuid,
  type PageCursor,
} from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaMediaFiles, cinemaMovies } from '#/db/schemas/cinema.js'
import { and, eq, inArray, isNotNull, or } from 'drizzle-orm'

import {
  backdropClaim,
  backdropFullClaim,
  getMovieQuery,
  posterClaim,
  toCatalogMovie,
  toPlayableMovies,
} from './get-movie-query.js'
import type { CatalogMovie, MovieArtTarget, PlayableMovie } from './types.js'

/** One playable movie with the caller's progress, or null when missing or it has no files. */
export async function getPlayableMovieById(
  db: DbOrTx,
  movieId: string,
  userId: string,
): Promise<PlayableMovie | null> {
  const { query, hasFile } = getMovieQuery(db, userId)
  const rows = await query
    .where(and(hasFile, eq(cinemaMovies.id, uuid(movieId))))
    .limit(1)
    .catch(noRowsOnBadUuid)
  return toPlayableMovies(rows)[0] ?? null
}

/** The library movie for a TMDB ID, with or without a file, or null when it was never added. */
export async function getMovieIdByTmdbId(
  db: DbOrTx,
  tmdbId: number,
): Promise<string | null> {
  const [row] = await db
    .select({ id: cinemaMovies.id })
    .from(cinemaMovies)
    .where(eq(cinemaMovies.tmdbId, tmdbId))
    .limit(1)
  return row?.id ?? null
}

/** Library movie IDs keyed by TMDB ID, for only the given movies that have a playable file. */
export async function getPlayableMovieIdsByTmdbIds(
  db: DbOrTx,
  tmdbIds: number[],
): Promise<Map<number, string>> {
  if (tmdbIds.length === 0) {
    return new Map()
  }
  const rows = await db
    .selectDistinct({ id: cinemaMovies.id, tmdbId: cinemaMovies.tmdbId })
    .from(cinemaMovies)
    .innerJoin(cinemaMediaFiles, eq(cinemaMediaFiles.movieId, cinemaMovies.id))
    .where(inArray(cinemaMovies.tmdbId, tmdbIds))
  return new Map(rows.map((row) => [row.tmdbId, row.id]))
}

/**
 * Library movies by TMDB ID, with or without a file, so evicted ones come back marked not
 * available. TMDB IDs with no library movie are left out.
 */
export async function getMoviesByTmdbIds(
  db: DbOrTx,
  tmdbIds: number[],
  userId: string,
): Promise<CatalogMovie[]> {
  if (tmdbIds.length === 0) {
    return []
  }
  const { query } = getMovieQuery(db, userId)
  const rows = await query.where(inArray(cinemaMovies.tmdbId, tmdbIds))
  return rows.map(toCatalogMovie)
}

/** Keyset-paged movies whose poster or backdrop needs copying, replacing, or clearing. */
export async function getMoviesNeedingArt(
  db: DbOrTx,
  options: { after?: PageCursor; limit: number; now: Date },
): Promise<MovieArtTarget[]> {
  const rows = await db
    .select({
      movie: cinemaMovies,
      posterClaim: { objectId: posterClaim.objectId },
      backdropClaim: { objectId: backdropClaim.objectId },
      backdropFullClaim: { objectId: backdropFullClaim.objectId },
    })
    .from(cinemaMovies)
    .leftJoin(
      posterClaim,
      activeClaimOn(posterClaim, cinemaMovies.posterObjectId),
    )
    .leftJoin(
      backdropClaim,
      activeClaimOn(backdropClaim, cinemaMovies.backdropObjectId),
    )
    .leftJoin(
      backdropFullClaim,
      activeClaimOn(backdropFullClaim, cinemaMovies.backdropFullObjectId),
    )
    .where(
      and(
        or(
          and(
            artSlotNeedsSync(
              cinemaMovies.posterPath,
              cinemaMovies.posterSyncedPath,
              cinemaMovies.posterObjectId,
              posterClaim.objectId,
            ),
            artSlotDue(
              cinemaMovies.posterPath,
              cinemaMovies.posterNextTryAt,
              cinemaMovies.posterGaveUpPath,
              options.now,
            ),
          ),
          and(
            artSlotNeedsSync(
              cinemaMovies.backdropPath,
              cinemaMovies.backdropSyncedPath,
              cinemaMovies.backdropObjectId,
              backdropClaim.objectId,
            ),
            artSlotDue(
              cinemaMovies.backdropPath,
              cinemaMovies.backdropNextTryAt,
              cinemaMovies.backdropGaveUpPath,
              options.now,
            ),
          ),
          and(
            artSlotNeedsSync(
              cinemaMovies.backdropPath,
              cinemaMovies.backdropFullSyncedPath,
              cinemaMovies.backdropFullObjectId,
              backdropFullClaim.objectId,
            ),
            artSlotDue(
              cinemaMovies.backdropPath,
              cinemaMovies.backdropFullNextTryAt,
              cinemaMovies.backdropFullGaveUpPath,
              options.now,
            ),
          ),
        ),
        options.after
          ? keysetAfterTz(
              cinemaMovies.createdAt,
              cinemaMovies.id,
              options.after,
            )
          : undefined,
      ),
    )
    .orderBy(...keysetOrder(cinemaMovies.createdAt, cinemaMovies.id))
    .limit(options.limit)

  return rows.map((row) => ({
    id: row.movie.id,
    createdAt: row.movie.createdAt,
    posterPath: row.movie.posterPath,
    posterSyncedPath: row.movie.posterSyncedPath,
    posterObjectId: row.movie.posterObjectId,
    posterClaimActive: row.posterClaim !== null,
    posterRetry: {
      failures: row.movie.posterFailures,
      nextTryAt: row.movie.posterNextTryAt,
      gaveUpPath: row.movie.posterGaveUpPath,
    },
    backdropPath: row.movie.backdropPath,
    backdropSyncedPath: row.movie.backdropSyncedPath,
    backdropObjectId: row.movie.backdropObjectId,
    backdropClaimActive: row.backdropClaim !== null,
    backdropRetry: {
      failures: row.movie.backdropFailures,
      nextTryAt: row.movie.backdropNextTryAt,
      gaveUpPath: row.movie.backdropGaveUpPath,
    },
    backdropFullSyncedPath: row.movie.backdropFullSyncedPath,
    backdropFullObjectId: row.movie.backdropFullObjectId,
    backdropFullClaimActive: row.backdropFullClaim !== null,
    backdropFullRetry: {
      failures: row.movie.backdropFullFailures,
      nextTryAt: row.movie.backdropFullNextTryAt,
      gaveUpPath: row.movie.backdropFullGaveUpPath,
    },
  }))
}

/** Stored original languages keyed by TMDB ID, for only the given movies that have one. */
export async function getMovieLanguagesByTmdbIds(
  db: DbOrTx,
  tmdbIds: number[],
): Promise<Map<number, string>> {
  if (tmdbIds.length === 0) {
    return new Map()
  }
  const rows = await db
    .select({
      tmdbId: cinemaMovies.tmdbId,
      originalLanguage: cinemaMovies.originalLanguage,
    })
    .from(cinemaMovies)
    .where(inArray(cinemaMovies.tmdbId, tmdbIds))
  return new Map(
    rows.flatMap((row) =>
      row.originalLanguage ? [[row.tmdbId, row.originalLanguage]] : [],
    ),
  )
}

/** A movie's TMDB ID and stored original language, or null when the movie does not exist. */
export async function getMovieLanguageById(
  db: DbOrTx,
  movieId: string,
): Promise<{ tmdbId: number; originalLanguage: string | null } | null> {
  const [row] = await db
    .select({
      tmdbId: cinemaMovies.tmdbId,
      originalLanguage: cinemaMovies.originalLanguage,
    })
    .from(cinemaMovies)
    .where(eq(cinemaMovies.id, uuid(movieId)))
    .limit(1)
    .catch(noRowsOnBadUuid)
  return row ?? null
}
