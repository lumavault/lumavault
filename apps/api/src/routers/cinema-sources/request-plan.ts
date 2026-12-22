// Turns a viewer's request for a movie, an episode, or a season into the titles to queue and
// their priorities, using TMDB for episode lists and the library for what is already playable.
import { Code, ConnectError } from '@connectrpc/connect'
import { isRelayMode } from '#/data/cinema/download-job/modes.js'
import {
  isMovieReleased,
  isReleased,
  isWaitingForRelease,
  releaseTimeForAirDate,
} from '#/data/cinema/download-job/release.js'
import type {
  DownloadTarget,
  NewDownloadJob,
  RequestModeValue,
} from '#/data/cinema/download-job/types.js'
import { getPlayableEpisodesBySeriesId } from '#/data/cinema/episode/get-episode.js'
import { getPlayableMovieIdsByTmdbIds } from '#/data/cinema/movie/get-movie.js'
import type { MyListTitle } from '#/data/cinema/my-list/types.js'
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
  AUTO_QUEUE_EPISODES_AHEAD,
  MY_LIST_EPISODES_QUEUED,
} from './constants.js'
import {
  episodeNoAirDateError,
  movieNotReleasedError,
  seasonRelayModeError,
  titleInLibraryError,
  unreleasedPlayNowError,
  type RequestTargetValue,
} from './convert.js'

/** A job to queue, and whether the viewer's request on it is auto-queued rather than their own. */
export type PlannedJob = NewDownloadJob & { autoQueued: boolean }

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

function episodeJob(
  series: TmdbSeriesDetails,
  seasonNumber: number,
  episode: TmdbEpisodeDetails,
  priority: NewDownloadJob['priority'],
  mode: RequestModeValue = 'when_ready',
  autoQueued = false,
): PlannedJob {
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
    releaseAt: releaseTimeForAirDate(episode.airDate),
    priority,
    mode,
    autoQueued,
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

// An episode found in its season's sorted episode list.
interface EpisodeAt {
  seasonNumber: number
  episodes: TmdbEpisodeDetails[]
  index: number
  episode: TmdbEpisodeDetails
}

// The episode after the given one: the next in its season, else the first episode of the next
// numbered season. Specials (season 0) never cross into another season.
async function nextEpisode(
  tmdb: TmdbClient,
  series: TmdbSeriesDetails,
  seasonNumber: number,
  episodes: TmdbEpisodeDetails[],
  index: number,
): Promise<EpisodeAt | null> {
  const sameSeason = episodes[index + 1]
  if (sameSeason) {
    return { seasonNumber, episodes, index: index + 1, episode: sameSeason }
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
  return first
    ? {
        seasonNumber: nextSeason,
        episodes: nextEpisodes,
        index: 0,
        episode: first,
      }
    : null
}

// Up to count released episodes after the given one, crossing into later seasons, stopping at
// the first one that is not out yet.
async function followingAiredEpisodes(
  tmdb: TmdbClient,
  series: TmdbSeriesDetails,
  from: Omit<EpisodeAt, 'episode'>,
  now: Date,
  count: number,
): Promise<EpisodeAt[]> {
  const found: EpisodeAt[] = []
  let at = from
  while (found.length < count) {
    const next = await nextEpisode(
      tmdb,
      series,
      at.seasonNumber,
      at.episodes,
      at.index,
    )
    if (!next || !isReleased(next.episode.airDate, now)) {
      break
    }
    found.push(next)
    at = next
  }
  return found
}

/**
 * The jobs that keep a series going once a viewer plays an episode: the next aired episodes,
 * auto-queued as Download. Episodes already in the library are left out, and the first one
 * left is medium and the rest low. Empty when TMDB does not know the played episode or nothing
 * after it has aired. Earlier missing episodes are left alone.
 */
export async function planNextEpisodes(
  ctx: ModuleContext,
  played: { tmdbSeriesId: number; seasonNumber: number; episodeNumber: number },
  userId: string,
  now = new Date(),
): Promise<PlannedJob[]> {
  const tmdb = resolveTmdb(ctx)
  const [series, episodes] = await Promise.all([
    withCatalogErrors(() => tmdb.getSeries(played.tmdbSeriesId)),
    getSeasonEpisodes(tmdb, played.tmdbSeriesId, played.seasonNumber),
  ])
  const index =
    episodes?.findIndex((e) => e.episodeNumber === played.episodeNumber) ?? -1
  if (!series || !episodes || index < 0) {
    return []
  }
  const following = await followingAiredEpisodes(
    tmdb,
    series,
    { seasonNumber: played.seasonNumber, episodes, index },
    now,
    AUTO_QUEUE_EPISODES_AHEAD,
  )
  const jobs = following.map((at) =>
    episodeJob(series, at.seasonNumber, at.episode, 'low', 'when_ready', true),
  )
  const library = await inLibraryKeys(
    ctx.db,
    jobs.map((j) => j.target),
    userId,
  )
  // The first one still missing is the next the viewer needs, so it goes medium.
  return jobs
    .filter((j) => !library.has(targetKey(j.target)))
    .map((j, i) => (i === 0 ? { ...j, priority: 'medium' } : j))
}

/**
 * The jobs a request needs, in title order. A movie or episode is high; an episode also
 * auto-queues the next aired episode at medium. A season queues its aired episodes low, with the
 * first two high and medium. Aired means the release time has passed. Titles already in the
 * library are left out, and a request for nothing but in-library titles fails with
 * AlreadyExists. Play now applies to the movie or episode asked for only; a next episode queued
 * alongside it stays Download, and a season fails with InvalidArgument. An episode not out yet
 * is queued to wait for its release; Play now on it, an episode with no air date, and a movie
 * not out yet fail with FailedPrecondition.
 */
export async function planRequest(
  ctx: ModuleContext,
  target: RequestTargetValue,
  userId: string,
  mode: RequestModeValue,
  now = new Date(),
): Promise<PlannedJob[]> {
  if (isRelayMode(mode) && target.kind === 'season') {
    throw seasonRelayModeError()
  }
  const tmdb = resolveTmdb(ctx)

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
    // A movie cannot wait for its release yet, so one not out, or with no date, is refused.
    if (!isMovieReleased(movie.releaseDate, now)) {
      throw movieNotReleasedError()
    }
    return [
      {
        target,
        displayTitle: movie.title,
        posterPath: movie.posterPath,
        priority: 'high',
        mode,
        autoQueued: false,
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
      mode,
    )
    const [next] = await followingAiredEpisodes(
      tmdb,
      series,
      { seasonNumber: target.seasonNumber, episodes, index },
      now,
      1,
    )
    const jobs = next
      ? [
          requested,
          episodeJob(
            series,
            next.seasonNumber,
            next.episode,
            'medium',
            'when_ready',
            true,
          ),
        ]
      : [requested]
    const library = await inLibraryKeys(
      ctx.db,
      jobs.map((j) => j.target),
      userId,
    )
    if (library.has(targetKey(requested.target))) {
      throw titleInLibraryError()
    }
    // An episode not out yet waits for its release, which needs a known date and Download.
    const releaseAt = requested.releaseAt ?? null
    if (releaseAt === null) {
      throw episodeNoAirDateError()
    }
    if (isRelayMode(mode) && isWaitingForRelease({ releaseAt }, now)) {
      throw unreleasedPlayNowError()
    }
    return jobs.filter((j) => !library.has(targetKey(j.target)))
  }

  const aired = episodes
    .filter((e) => isReleased(e.airDate, now))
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

/** A series episode by its season and episode numbers. */
export interface EpisodeNumbers {
  seasonNumber: number
  episodeNumber: number
}

// The first aired episodes of a series, starting from its first numbered season and crossing
// into later ones. Empty for a series with only specials.
async function firstAiredEpisodes(
  tmdb: TmdbClient,
  series: TmdbSeriesDetails,
  now: Date,
  count: number,
): Promise<EpisodeAt[]> {
  const first = series.seasons
    .map((s) => s.seasonNumber)
    .filter((n) => n > 0)
    .sort((a, b) => a - b)[0]
  if (first === undefined) {
    return []
  }
  const episodes = (await getSeasonEpisodes(tmdb, series.tmdbId, first)) ?? []
  // Starting before the first episode makes it the first one followed.
  return followingAiredEpisodes(
    tmdb,
    series,
    { seasonNumber: first, episodes, index: -1 },
    now,
    count,
  )
}

// Up to count aired episodes after the given one, or none when TMDB does not list it.
async function airedEpisodesAfter(
  tmdb: TmdbClient,
  series: TmdbSeriesDetails,
  after: EpisodeNumbers,
  now: Date,
  count: number,
): Promise<EpisodeAt[]> {
  const episodes = await getSeasonEpisodes(
    tmdb,
    series.tmdbId,
    after.seasonNumber,
  )
  const index =
    episodes?.findIndex((e) => e.episodeNumber === after.episodeNumber) ?? -1
  if (!episodes || index < 0) {
    return []
  }
  return followingAiredEpisodes(
    tmdb,
    series,
    { seasonNumber: after.seasonNumber, episodes, index },
    now,
    count,
  )
}

/**
 * The jobs a My List save queues for a title outside the library, all low, Download and
 * auto-queued. A movie queues itself once it is out. A series queues its first aired episodes,
 * plus those after lastWatched when given, in episode order without repeats. Empty when the
 * title has any playable file, TMDB does not know it, or nothing is out.
 */
export async function planSavedTitle(
  ctx: ModuleContext,
  title: MyListTitle,
  lastWatched: EpisodeNumbers | null,
  now = new Date(),
): Promise<PlannedJob[]> {
  const tmdb = resolveTmdb(ctx)
  if (title.kind === 'movie') {
    const [playable, movie] = await Promise.all([
      getPlayableMovieIdsByTmdbIds(ctx.db, [title.tmdbId]),
      withCatalogErrors(() => tmdb.getMovie(title.tmdbId)),
    ])
    if (
      playable.size > 0 ||
      !movie ||
      !isMovieReleased(movie.releaseDate, now)
    ) {
      return []
    }
    return [
      {
        target: { kind: 'movie', tmdbMovieId: title.tmdbId },
        displayTitle: movie.title,
        posterPath: movie.posterPath,
        priority: 'low',
        mode: 'when_ready',
        autoQueued: true,
      },
    ]
  }

  const [playable, series] = await Promise.all([
    getPlayableSeriesIdsByTmdbIds(ctx.db, [title.tmdbId]),
    withCatalogErrors(() => tmdb.getSeries(title.tmdbId)),
  ])
  if (playable.size > 0 || !series) {
    return []
  }
  const [first, resumed] = await Promise.all([
    firstAiredEpisodes(tmdb, series, now, MY_LIST_EPISODES_QUEUED),
    lastWatched
      ? airedEpisodesAfter(
          tmdb,
          series,
          lastWatched,
          now,
          MY_LIST_EPISODES_QUEUED,
        )
      : [],
  ])
  const episodes = new Map<string, EpisodeAt>()
  for (const at of [...first, ...resumed]) {
    episodes.set(`${at.seasonNumber}:${at.episode.episodeNumber}`, at)
  }
  // Title order, so concurrent saves lock job rows in the same order.
  return [...episodes.values()]
    .sort(
      (a, b) =>
        a.seasonNumber - b.seasonNumber ||
        a.episode.episodeNumber - b.episode.episodeNumber,
    )
    .map((at) =>
      episodeJob(
        series,
        at.seasonNumber,
        at.episode,
        'low',
        'when_ready',
        true,
      ),
    )
}
