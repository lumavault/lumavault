import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getContinueWatchingEpisodes } from '#/data/cinema/episode/get-episode.js'
import {
  getContinueWatchingMovies,
  getRecentlyAddedMovies,
} from '#/data/cinema/movie/get-home-movies.js'
import { getRecentlyAddedSeries } from '#/data/cinema/series/get-home-series.js'
import type { ApiModule } from '#/server/modules.js'

import { HOME_HERO_LIMIT, HOME_ROW_LIMIT } from './constants.js'
import {
  createArtUrlSigner,
  movieToWire,
  requireCinemaAccess,
  seriesSummaryToWire,
} from './convert.js'
import {
  catalogItemToWire,
  continueWatchingItemToWire,
} from './home-convert.js'

function mergeLatest<T>(
  entries: { sortAt: Date; id: string; value: T }[],
  limit: number,
): T[] {
  return entries
    .sort((a, b) => {
      const diff = b.sortAt.getTime() - a.sortAt.getTime()
      return diff !== 0 ? diff : b.id.localeCompare(a.id)
    })
    .slice(0, limit)
    .map((entry) => entry.value)
}

export const module: ApiModule = {
  name: 'cinema-home',
  rpc(router, ctx) {
    const artUrl = createArtUrlSigner(ctx)

    router.rpc(CinemaService.method.getHome, async (_req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const rowOptions = { userId: viewer.userId, limit: HOME_ROW_LIMIT }
      const [recentMovies, recentSeries, continueMovies, continueEpisodes] =
        await Promise.all([
          getRecentlyAddedMovies(ctx.db, rowOptions),
          getRecentlyAddedSeries(ctx.db, rowOptions),
          getContinueWatchingMovies(ctx.db, rowOptions),
          getContinueWatchingEpisodes(ctx.db, rowOptions),
        ])

      const recentlyAdded = mergeLatest(
        [
          ...recentMovies.map((movie) => ({
            sortAt: movie.addedAt,
            id: movie.id,
            value: catalogItemToWire({ kind: 'movie', movie }, artUrl),
          })),
          ...recentSeries.map((series) => ({
            sortAt: series.addedAt,
            id: series.id,
            value: catalogItemToWire({ kind: 'series', series }, artUrl),
          })),
        ],
        HOME_ROW_LIMIT,
      )

      const continueWatching = mergeLatest(
        [
          ...continueMovies.map((item) => ({
            sortAt: item.progress.updatedAt,
            id: item.movie.id,
            value: continueWatchingItemToWire({ kind: 'movie', item }, artUrl),
          })),
          ...continueEpisodes.map((item) => ({
            sortAt: item.activityAt,
            id: item.episode.id,
            value: continueWatchingItemToWire(
              { kind: 'episode', item },
              artUrl,
            ),
          })),
        ],
        HOME_ROW_LIMIT,
      )

      return {
        heroes: recentlyAdded.slice(0, HOME_HERO_LIMIT),
        continueWatching,
        recentlyAdded,
        movies: recentMovies.map((m) => movieToWire(m, artUrl)),
        series: recentSeries.map((s) => seriesSummaryToWire(s, artUrl)),
      }
    })
  },
}
