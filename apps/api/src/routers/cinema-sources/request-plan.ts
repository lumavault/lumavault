// Turns a viewer's request for a movie, an episode, or a season into the titles to queue and
// their priorities, using TMDB for episode lists and the library for what is already playable.
import { Code, ConnectError } from '@connectrpc/connect'
import { isRelayMode } from '#/data/cinema/download-job/modes.js'
import type {
  DownloadTarget,
  NewDownloadJob,
  RequestModeValue,
} from '#/data/cinema/download-job/types.js'
import { getPlayableEpisodesBySeriesId } from '#/data/cinema/episode/get-episode.js'
import { getPlayableMovieIdsByTmdbIds } from '#/data/cinema/movie/get-movie.js'
import type { RequestOriginValue } from '#/data/cinema/request/types.js'
import { getPlayableSeriesIdsByTmdbIds } from '#/data/cinema/series/get-series.js'
import type { DbOrTx } from '#/db/index.js'
import type {
  TmdbClient,
  TmdbEpisodeDetails,
  TmdbSeriesDetails,
} from '#/lib/tmdb/index.js'
import { withCatalogErrors } from '#/routers/cinema/convert.js'
import type { ModuleContext } from '#/server/modules.js'
import {
  episodeDisplayTitle,
  resolveTmdb,
} from '#/services/cinema-library/index.js'

import {
  seasonRelayModeError,
  titleInLibraryError,
  type RequestTargetValue,
} from './convert.js'

/** A title to queue, and whether the viewer asked for it or it was queued for them. */
export type PlannedRequest = NewDownloadJob & { origin: RequestOriginValue }

/** A stable key for one movie or episode, for set lookups. */
export function targetKey(target: DownloadTarget): string {
  return target.kind === 'movie'
    ? `movie:${target.tmdbMovieId}`
    : `episode:${target.tmdbSeriesId}:${target.seasonNumber}:${target.episodeNumber}`
}

/** Keys of the given titles that have a playable file, the rule browse uses for in library. */
export async function inLibraryKeys(
  db: DbOrTx,
  targets: DownloadTarget[],
  userId: string,
): Promise<Set<string>> {
  const keys = new Set<string>()
  const movieIds = targets.flatMap((t) =>
    t.kind === 'movie' ? [t.tmdbMovieId] : [],
  )
  const seriesTmdbIds = [
    ...new Set(
      targets.flatMap((t) => (t.kind === 'episode' ? [t.tmdbSeriesId] : [])),
    ),
  ]
  const [movies, series] = await Promise.all([
    getPlayableMovieIdsByTmdbIds(db, movieIds),
    getPlayableSeriesIdsByTmdbIds(db, seriesTmdbIds),
  ])
  for (const tmdbMovieId of movies.keys()) {
    keys.add(targetKey({ kind: 'movie', tmdbMovieId }))
  }
  await Promise.all(
    [...series].map(async ([tmdbSeriesId, seriesId]) => {
      const episodes = await getPlayableEpisodesBySeriesId(db, seriesId, userId)
      for (const ep of episodes) {
        keys.add(
          targetKey({
            kind: 'episode',
            tmdbSeriesId,
            seasonNumber: ep.seasonNumber,
            episodeNumber: ep.episodeNumber,
          }),
        )
      }
    }),
  )
  return keys
}

function notFound(what: string): ConnectError {
  return new ConnectError(`catalog ${what} not found`, Code.NotFound)
}

// An episode with an air date today or earlier, in UTC. Unknown dates count as not aired.
function hasAired(episode: TmdbEpisodeDetails, today: string): boolean {
  return episode.airDate !== null && episode.airDate <= today
}

function episodeJob(
  series: TmdbSeriesDetails,
  seasonNumber: number,
  episode: TmdbEpisodeDetails,
  priority: NewDownloadJob['priority'],
  origin: RequestOriginValue = 'viewer',
  mode: RequestModeValue = 'when_ready',
): PlannedRequest {
  return {
    target: {
      kind: 'episode',
      tmdbSeriesId: series.tmdbId,
      seasonNumber,
      episodeNumber: episode.episodeNumber,
    },
    displayTitle: episodeDisplayTitle(
      series.title,
      seasonNumber,
      episode.episodeNumber,
    ),
    episodeTitle: episode.title,
    posterPath: series.posterPath,
    stillPath: episode.stillPath,
    priority,
    mode,
    origin,
  }
}

async function getSeasonEpisodes(
  tmdb: TmdbClient,
  tmdbSeriesId: number,
  seasonNumber: number,
): Promise<TmdbEpisodeDetails[] | null> {
  const season = await withCatalogErrors(() =>
    tmdb.getSeason(tmdbSeriesId, seasonNumber),
  )
  return season
    ? [...season.episodes].sort((a, b) => a.episodeNumber - b.episodeNumber)
    : null
}

async function getSeriesOrThrow(
  tmdb: TmdbClient,
  tmdbSeriesId: number,
): Promise<TmdbSeriesDetails> {
  const series = await withCatalogErrors(() => tmdb.getSeries(tmdbSeriesId))
  if (!series) {
    throw notFound('series')
  }
  return series
}

// The episode after the given one: the next in its season, else the first episode of the next
// numbered season. Specials (season 0) never cross into another season.
async function nextEpisode(
  tmdb: TmdbClient,
  series: TmdbSeriesDetails,
  seasonNumber: number,
  episodes: TmdbEpisodeDetails[],
  index: number,
): Promise<{ seasonNumber: number; episode: TmdbEpisodeDetails } | null> {
  const sameSeason = episodes[index + 1]
  if (sameSeason) {
    return { seasonNumber, episode: sameSeason }
  }
  if (seasonNumber === 0) {
    return null
  }
  const nextSeason = series.seasons
    .map((s) => s.seasonNumber)
    .filter((n) => n > seasonNumber)
    .sort((a, b) => a - b)[0]
  if (nextSeason === undefined) {
    return null
  }
  const nextEpisodes = await getSeasonEpisodes(tmdb, series.tmdbId, nextSeason)
  const first = nextEpisodes?.[0]
  return first ? { seasonNumber: nextSeason, episode: first } : null
}

/**
 * The jobs a request needs, in title order. A movie or episode is high; an episode also queues
 * the next aired episode at medium. A season queues its aired episodes low, with the first two
 * high and medium. Titles already in the library are left out, and a request for nothing but
 * in-library titles fails with AlreadyExists. Play now and Wait for quality apply to the movie
 * or episode asked for only; a next episode queued alongside it stays When ready, and a season
 * fails with InvalidArgument.
 */
export async function planRequest(
  ctx: ModuleContext,
  target: RequestTargetValue,
  userId: string,
  mode: RequestModeValue,
  now = new Date(),
): Promise<PlannedRequest[]> {
  if (isRelayMode(mode) && target.kind === 'season') {
    throw seasonRelayModeError()
  }
  const tmdb = resolveTmdb(ctx)
  const today = now.toISOString().slice(0, 10)

  if (target.kind === 'movie') {
    const movie = await withCatalogErrors(() =>
      tmdb.getMovie(target.tmdbMovieId),
    )
    if (!movie) {
      throw notFound('movie')
    }
    const library = await inLibraryKeys(ctx.db, [target], userId)
    if (library.has(targetKey(target))) {
      throw titleInLibraryError()
    }
    return [
      {
        target,
        displayTitle: movie.title,
        posterPath: movie.posterPath,
        priority: 'high',
        mode,
        origin: 'viewer',
      },
    ]
  }

  const [series, episodes] = await Promise.all([
    getSeriesOrThrow(tmdb, target.tmdbSeriesId),
    getSeasonEpisodes(tmdb, target.tmdbSeriesId, target.seasonNumber),
  ])
  if (!episodes) {
    throw notFound('season')
  }

  if (target.kind === 'episode') {
    const index = episodes.findIndex(
      (e) => e.episodeNumber === target.episodeNumber,
    )
    if (index < 0) {
      throw notFound('episode')
    }
    const requested = episodeJob(
      series,
      target.seasonNumber,
      episodes[index]!,
      'high',
      'viewer',
      mode,
    )
    const next = await nextEpisode(
      tmdb,
      series,
      target.seasonNumber,
      episodes,
      index,
    )
    const following =
      next && hasAired(next.episode, today)
        ? episodeJob(
            series,
            next.seasonNumber,
            next.episode,
            'medium',
            'automatic',
          )
        : null
    const jobs = following ? [requested, following] : [requested]
    const library = await inLibraryKeys(
      ctx.db,
      jobs.map((j) => j.target),
      userId,
    )
    if (library.has(targetKey(requested.target))) {
      throw titleInLibraryError()
    }
    return jobs.filter((j) => !library.has(targetKey(j.target)))
  }

  const aired = episodes
    .filter((e) => hasAired(e, today))
    .map((e) => episodeJob(series, target.seasonNumber, e, 'low'))
  const library = await inLibraryKeys(
    ctx.db,
    aired.map((j) => j.target),
    userId,
  )
  const missing = aired.filter((j) => !library.has(targetKey(j.target)))
  if (aired.length > 0 && missing.length === 0) {
    throw titleInLibraryError()
  }
  // As if the viewer asked for the first missing episode: it is high and the next is medium.
  return missing.map((job, i) => ({
    ...job,
    priority: i === 0 ? 'high' : i === 1 ? 'medium' : 'low',
  }))
}
