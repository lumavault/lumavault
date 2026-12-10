import { artSlotDue, artSlotNeedsSync } from '#/data/cinema/art.js'
import type { WatchProgressRow } from '#/data/cinema/watch-progress/types.js'
import {
  activeClaimOn,
  asDate,
  big,
  keysetAfterTz,
  keysetOrder,
  likeContains,
  uuid,
  type PageCursor,
} from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaMediaFiles,
  cinemaMovies,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import {
  and,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNotNull,
  or,
  sql,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import type {
  CatalogMovie,
  ContinueWatchingMovie,
  MovieArtTarget,
  PlayableMovie,
} from './types.js'

const posterClaim = alias(iamObjectClaims, 'movie_poster_claim')
const backdropClaim = alias(iamObjectClaims, 'movie_backdrop_claim')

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
  addedAt: Date | string | null
  progress: WatchProgressRow | null
}

function toCatalogMovie(row: MovieQueryRow): CatalogMovie {
  return {
    id: row.movie.id,
    tmdbId: row.movie.tmdbId,
    title: row.movie.title,
    overview: row.movie.overview,
    releaseYear: row.movie.releaseYear,
    runtimeMinutes: row.movie.runtimeMinutes,
    posterObjectId: row.posterObjectId,
    backdropObjectId: row.backdropObjectId,
    createdAt: row.movie.createdAt,
    addedAt: row.addedAt === null ? null : asDate(row.addedAt),
    progress: row.progress,
  }
}

// Narrows rows from a query filtered on hasMovieFile to playable movies.
function toPlayableMovies(rows: MovieQueryRow[]): PlayableMovie[] {
  return rows.flatMap((row) => {
    const movie = toCatalogMovie(row)
    return movie.addedAt ? [{ ...movie, addedAt: movie.addedAt }] : []
  })
}

// Catalog movies left joined to their files; library reads add hasFile so movies with no file stay hidden.
function selectMovies(db: DbOrTx, userId: string) {
  const movieFiles = playableMovieFiles(db)
  const query = db
    .select({
      movie: cinemaMovies,
      posterObjectId: posterClaim.objectId,
      backdropObjectId: backdropClaim.objectId,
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
  return { query, movieFiles, hasFile: isNotNull(movieFiles.movieId) }
}

/** One playable movie with the caller's progress, or null when missing or it has no files. */
export async function getPlayableMovieById(
  db: DbOrTx,
  movieId: string,
  userId: string,
): Promise<PlayableMovie | null> {
  const { query, hasFile } = selectMovies(db, userId)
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

/** One movie once in the library, with the caller's progress, or null when missing. addedAt is null when its file was removed. */
export async function getLibraryMovieById(
  db: DbOrTx,
  movieId: string,
  userId: string,
): Promise<CatalogMovie | null> {
  const { query } = selectMovies(db, userId)
  const [row] = await query
    .where(eq(cinemaMovies.id, uuid(movieId)))
    .limit(1)
    .catch(noRowsOnBadUuid)
  return row ? toCatalogMovie(row) : null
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

/** A cursor-paged slice of playable movies ordered by creation time and ID, with optional title search. */
export async function getPlayableMoviesPage(
  db: DbOrTx,
  options: {
    userId: string
    query?: string
    after?: PageCursor
    limit: number
  },
): Promise<PlayableMovie[]> {
  const { query, hasFile } = selectMovies(db, options.userId)
  const pattern = options.query ? likeContains(options.query) : undefined
  const rows = await query
    .where(
      and(
        hasFile,
        pattern ? ilike(cinemaMovies.title, pattern) : undefined,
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
  return toPlayableMovies(rows)
}

/** Playable movies ordered by most recently added media file first. */
export async function getRecentlyAddedMovies(
  db: DbOrTx,
  options: { userId: string; limit: number },
): Promise<PlayableMovie[]> {
  const { query, movieFiles, hasFile } = selectMovies(db, options.userId)
  const rows = await query
    .where(hasFile)
    .orderBy(desc(movieFiles.addedAt), desc(cinemaMovies.id))
    .limit(options.limit)
  return toPlayableMovies(rows)
}

/**
 * Movies the caller started and has not finished, ordered by latest progress update. Movies
 * whose file was removed stay listed, with addedAt null.
 */
export async function getContinueWatchingMovies(
  db: DbOrTx,
  options: { userId: string; limit: number },
): Promise<ContinueWatchingMovie[]> {
  const { query } = selectMovies(db, options.userId)
  const rows = await query
    .where(
      and(
        eq(cinemaWatchProgress.userId, options.userId),
        eq(cinemaWatchProgress.finished, false),
        gt(cinemaWatchProgress.positionMs, big(0n)),
      ),
    )
    .orderBy(desc(cinemaWatchProgress.updatedAt), desc(cinemaMovies.id))
    .limit(options.limit)

  return rows.flatMap((row) => {
    const movie = toCatalogMovie(row)
    return movie.progress ? [{ movie, progress: movie.progress }] : []
  })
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
  }))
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
