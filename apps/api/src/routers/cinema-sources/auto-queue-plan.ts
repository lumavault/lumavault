// Plans the downloads queued for a viewer without them asking: the next episodes after one they
// play, and a title they save to My List.
import { isMovieReleased } from '#/data/cinema/download-job/release.js'
import { getPlayableMovieIdsByTmdbIds } from '#/data/cinema/movie/get-movie.js'
import type { MyListTitle } from '#/data/cinema/my-list/types.js'
import { getPlayableSeriesIdsByTmdbIds } from '#/data/cinema/series/get-series.js'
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

/**
 * The jobs a My List save queues for a title outside the library, all low, Download and
 * auto-queued. A movie queues itself once it is out. A series queues its first aired episodes,
 * plus those after lastWatched when given, in episode order without repeats. An unfinished
 * lastWatched is queued too, since it is the one the viewer resumes. Empty when the
 * title has any playable file, TMDB does not know it, or nothing is out.
 */
export async function planSavedTitle(
  ctx: ModuleContext,
  title: MyListTitle,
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

  const playable = await getPlayableSeriesIdsByTmdbIds(ctx.db, [title.tmdbId])
  if (playable.size > 0) {
    return []
  }
  const series = await withCatalogErrors(() => tmdb.getSeries(title.tmdbId))
  if (!series) {
    return []
  }
  const [first, resumed] = await Promise.all([
    firstAiredEpisodes(tmdb, series, now, MY_LIST_EPISODES_QUEUED),
    lastWatched
      ? episodesAfter(tmdb, series, lastWatched, now, MY_LIST_EPISODES_QUEUED, {
          including: !lastWatched.finished,
        })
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
