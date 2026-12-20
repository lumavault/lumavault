// Reads a movie or series that is not in the library, for its title page and for My List. Basics
// come from a stored similar title when one exists; the rest comes from TMDB and is not stored.
import { getGenreIdsByTmdbIds } from '#/data/cinema/genre/get-genre.js'
import { getStoredSimilarTitleBasics } from '#/data/cinema/similar-title/get-similar-title.js'
import type { SimilarTitleBasics } from '#/data/cinema/similar-title/types.js'
import type { TitleKind } from '#/data/cinema/title.js'
import {
  sharedTitleDetailsCache,
  TmdbError,
  type TmdbCastMember,
  type TmdbPerson,
  type TmdbSeasonDetails,
  type TmdbSeasonSummary,
  type TmdbSimilarTitle,
  type TmdbTitleDetails,
  type TmdbTitleDetailsCache,
  type TmdbTrailer,
} from '#/lib/tmdb/index.js'
import { libraryIdsFor } from '#/routers/cinema/library-ids.js'
import type { ModuleContext } from '#/server/modules.js'

/** A genre of an outside title. id is the stored genre's ID, or null when none is stored. */
export interface OutsideTitleGenre {
  id: string | null
  name: string
}

/** A similar title of an outside title, with its library ID when it is playable in the library. */
export interface OutsideSimilarTitle extends TmdbSimilarTitle {
  libraryId: string | undefined
}

/**
 * A title outside the library. checked is false when TMDB could not be reached: then only the
 * stored basics are known and every list is empty.
 */
export interface OutsideTitle {
  kind: TitleKind
  tmdbId: number
  checked: boolean
  basics: SimilarTitleBasics
  ageRating: string | null
  score: number | null
  genres: OutsideTitleGenre[]
  cast: TmdbCastMember[]
  crew: TmdbPerson[]
  trailers: TmdbTrailer[]
  similar: OutsideSimilarTitle[]
  seasons: TmdbSeasonSummary[]
}

// Runs a cached TMDB read, or gives undefined when TMDB cannot be reached or is not configured.
async function readTmdb<T>(
  ctx: Pick<ModuleContext, 'tmdb'>,
  read: (cache: TmdbTitleDetailsCache) => Promise<T>,
): Promise<T | undefined> {
  if (!ctx.tmdb) {
    return undefined
  }
  try {
    return await read(sharedTitleDetailsCache(ctx.tmdb))
  } catch (err) {
    if (err instanceof TmdbError) {
      return undefined
    }
    throw err
  }
}

/** TMDB details of any title: null when TMDB does not know it, undefined when it cannot be reached. */
export function fetchTitleDetails(
  ctx: Pick<ModuleContext, 'tmdb'>,
  kind: TitleKind,
  tmdbId: number,
): Promise<TmdbTitleDetails | null | undefined> {
  return readTmdb(ctx, (cache) => cache.get(kind, tmdbId))
}

/** One TMDB season: null when TMDB does not know it, undefined when it cannot be reached. */
export function fetchSeason(
  ctx: Pick<ModuleContext, 'tmdb'>,
  tmdbSeriesId: number,
  seasonNumber: number,
): Promise<TmdbSeasonDetails | null | undefined> {
  return readTmdb(ctx, (cache) => cache.getSeason(tmdbSeriesId, seasonNumber))
}

/**
 * Reads a title outside the library by kind and TMDB ID. Returns null when TMDB does not know
 * the ID. Throws TmdbError unavailable when TMDB cannot be reached and no basics are stored.
 */
export async function getOutsideTitle(
  ctx: Pick<ModuleContext, 'db' | 'tmdb'>,
  kind: TitleKind,
  tmdbId: number,
): Promise<OutsideTitle | null> {
  const [stored, details] = await Promise.all([
    getStoredSimilarTitleBasics(ctx.db, kind, tmdbId),
    fetchTitleDetails(ctx, kind, tmdbId),
  ])
  if (details === null) {
    return null
  }
  if (details === undefined) {
    if (!stored) {
      throw new TmdbError('unavailable', 'TMDB could not be reached')
    }
    return {
      kind,
      tmdbId,
      checked: false,
      basics: stored,
      ageRating: null,
      score: null,
      genres: [],
      cast: [],
      crew: [],
      trailers: [],
      similar: [],
      seasons: [],
    }
  }
  const [genreIdByTmdbId, libraryIdOf] = await Promise.all([
    getGenreIdsByTmdbIds(
      ctx.db,
      details.genres.map((g) => g.tmdbId),
    ),
    libraryIdsFor(ctx.db, details.similar),
  ])
  return {
    kind,
    tmdbId,
    checked: true,
    basics: stored ?? {
      title: details.title,
      year: details.releaseYear,
      overview: details.overview,
      posterPath: details.posterPath,
      backdropPath: details.backdropPath,
    },
    ageRating: details.ageRating,
    score: details.score,
    genres: details.genres
      .map((g) => ({ id: genreIdByTmdbId.get(g.tmdbId) ?? null, name: g.name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    cast: details.cast,
    crew: details.crew,
    trailers: details.trailers,
    similar: details.similar.map((s) => ({ ...s, libraryId: libraryIdOf(s) })),
    seasons: details.seasons,
  }
}

export { keepAvailableSimilar } from './available-similar.js'
