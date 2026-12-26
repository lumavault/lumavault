// Plans the downloads queued for a viewer without them asking: the next episodes after one they
// play, and a title they save to My List.
import {
  isMovieReleased,
  isReleased,
} from '#/data/cinema/download-job/release.js'
import { getPlayableMovieIdsByTmdbIds } from '#/data/cinema/movie/get-movie.js'
import type { MyListTitle } from '#/data/cinema/my-list/types.js'
import type { TmdbClient, TmdbSeriesDetails } from '#/lib/tmdb/index.js'
import { withCatalogErrors } from '#/routers/cinema/convert.js'
import type { ModuleContext } from '#/server/modules.js'
import { resolveTmdb } from '#/services/cinema-library/index.js'

import {
  AUTO_QUEUE_EPISODES_AHEAD,
  MY_LIST_EPISODES_QUEUED,
} from './constants.js'
import {
  episodeJob,
  followingEpisodes,
  getSeasonEpisodes,
  inLibraryKeys,
  targetKey,
  type EpisodeAt,
  type PlannedJob,
} from './request-plan.js'

/** A series episode by its season and episode numbers. */
export interface EpisodeNumbers {
  seasonNumber: number
  episodeNumber: number
}

/** An episode a viewer watched, and whether they watched it to the end. */
export type WatchedEpisode = EpisodeNumbers & { finished: boolean }

// Up to count aired episodes after the given one, or none when TMDB does not list it. With
// including set, the given episode comes first, ahead of the count after it. includeUnaired
// lets the next unaired episode with an air date take one of those places.
async function episodesAfter(
  tmdb: TmdbClient,
  series: TmdbSeriesDetails,
  after: EpisodeNumbers,
  now: Date,
  count: number,
  { including = false, includeUnaired = false } = {},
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
  return followingEpisodes(
    tmdb,
    series,
    {
      seasonNumber: after.seasonNumber,
      episodes,
      index: including ? index - 1 : index,
    },
    now,
    including ? count + 1 : count,
    { includeUnaired },
  )
}

/**
 * The jobs that keep a series going once a viewer plays an episode: the next aired episodes,
 * auto-queued as Download. When the aired ones run out, the next unaired episode with an air
 * date is queued too, to wait for its release. Episodes already in the library are left out,
 * and the first one left is medium and the rest low. Empty when TMDB does not know the played
 * episode, or none after it has aired or has an air date. Earlier missing episodes are left
 * alone.
 */
export async function planNextEpisodes(
  ctx: ModuleContext,
  played: EpisodeNumbers & { tmdbSeriesId: number },
  userId: string,
  now = new Date(),
): Promise<PlannedJob[]> {
  const tmdb = resolveTmdb(ctx)
  const series = await withCatalogErrors(() =>
    tmdb.getSeries(played.tmdbSeriesId),
  )
  if (!series) {
    return []
  }
  const following = await episodesAfter(
    tmdb,
    series,
    played,
    now,
    AUTO_QUEUE_EPISODES_AHEAD,
    { includeUnaired: true },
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
  return followingEpisodes(
    tmdb,
    series,
    { seasonNumber: first, episodes, index: -1 },
    now,
    count,
  )
}

// The first episodes of the season now airing: the latest numbered season whose first episode
// is out, if some of it is not out yet. Those not out wait for their release, and those with no
// air date are left out. Empty when no season is airing.
async function airingSeasonStart(
  tmdb: TmdbClient,
  series: TmdbSeriesDetails,
  now: Date,
  count: number,
): Promise<EpisodeAt[]> {
  const newestFirst = series.seasons
    .map((s) => s.seasonNumber)
    .filter((n) => n > 0)
    .sort((a, b) => b - a)
  for (const seasonNumber of newestFirst) {
    const episodes =
      (await getSeasonEpisodes(tmdb, series.tmdbId, seasonNumber)) ?? []
    // An announced season that has not started leaves the one before it to check.
    if (!isReleased(episodes[0]?.airDate ?? null, now)) {
      continue
    }
    if (episodes.every((e) => isReleased(e.airDate, now))) {
      return []
    }
    return episodes
      .slice(0, count)
      .map((episode, index) => ({ seasonNumber, episodes, index, episode }))
      .filter((at) => at.episode.airDate !== null)
  }
  return []
}

/**
 * The jobs a My List save queues for a title, all low, Download and auto-queued. A movie queues
 * itself once it is out, unless it has a playable file. A series queues its first aired
 * episodes, those after lastWatched when given, and the first of the season now airing, in
 * episode order without repeats. An unfinished lastWatched is queued too, since it is the one
 * the viewer resumes. Episodes already in the library are left out. Jobs come in title order,
 * with delays that queue the first of each of those three groups, then the seconds, and so on.
 * Empty when TMDB does not know the title or nothing is left to queue.
 */
export async function planSavedTitle(
  ctx: ModuleContext,
  title: MyListTitle,
  userId: string,
  lastWatched: WatchedEpisode | null,
  now = new Date(),
): Promise<PlannedJob[]> {
  const tmdb = resolveTmdb(ctx)
  if (title.kind === 'movie') {
    // A stored title needs nothing, so its save never waits on TMDB.
    const playable = await getPlayableMovieIdsByTmdbIds(ctx.db, [title.tmdbId])
    if (playable.size > 0) {
      return []
    }
    const movie = await withCatalogErrors(() => tmdb.getMovie(title.tmdbId))
    if (!movie || !isMovieReleased(movie.releaseDate, now)) {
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

  const series = await withCatalogErrors(() => tmdb.getSeries(title.tmdbId))
  if (!series) {
    return []
  }
  const [first, resumed, airing] = await Promise.all([
    firstAiredEpisodes(tmdb, series, now, MY_LIST_EPISODES_QUEUED),
    lastWatched
      ? episodesAfter(tmdb, series, lastWatched, now, MY_LIST_EPISODES_QUEUED, {
          including: !lastWatched.finished,
        })
      : [],
    airingSeasonStart(tmdb, series, now, MY_LIST_EPISODES_QUEUED),
  ])
  // An episode's round is its place in its group, the earliest when it is in more than one.
  const episodes = new Map<string, { at: EpisodeAt; round: number }>()
  for (const group of [first, resumed, airing]) {
    group.forEach((at, index) => {
      const key = `${at.seasonNumber}:${at.episode.episodeNumber}`
      const round = Math.min(index, episodes.get(key)?.round ?? index)
      episodes.set(key, { at, round })
    })
  }
  // Title order, so concurrent saves lock job rows in the same order.
  const jobs = [...episodes.values()]
    .sort(
      ({ at: a }, { at: b }) =>
        a.seasonNumber - b.seasonNumber ||
        a.episode.episodeNumber - b.episode.episodeNumber,
    )
    .map(({ at, round }) => ({
      ...episodeJob(
        series,
        at.seasonNumber,
        at.episode,
        'low',
        'when_ready',
        true,
      ),
      // One millisecond a round is enough to order them.
      queueDelayMs: round,
    }))
  const library = await inLibraryKeys(
    ctx.db,
    jobs.map((j) => j.target),
    userId,
  )
  return jobs.filter((j) => !library.has(targetKey(j.target)))
}
