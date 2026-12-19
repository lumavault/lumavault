import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  CinemaService,
  ShelfKind,
  type ShelfSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getContinueWatchingEpisodes } from '#/data/cinema/episode/get-episode.js'
import {
  getContinueWatchingMovies,
  getRecentlyAddedMovies,
} from '#/data/cinema/movie/get-home-movies.js'
import { getRecentlyAddedSeries } from '#/data/cinema/series/get-home-series.js'
import type { ApiModule } from '#/server/modules.js'

import { createCatalogImageUrlSigner } from './catalog-images.js'
import {
  HOME_HERO_LIMIT,
  HOME_ROW_LIMIT,
  HOME_SHELF_TITLES,
} from './constants.js'
import { createArtUrlSigner, requireCinemaAccess } from './convert.js'
import {
  catalogItemToWire,
  shelfItemToWire,
  type CatalogEntry,
  type ContinueWatchingEntry,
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
    const imageUrl = createCatalogImageUrlSigner(ctx)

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

      const recentlyAdded = mergeLatest<CatalogEntry>(
        [
          ...recentMovies.map((movie) => ({
            sortAt: movie.addedAt,
            id: movie.id,
            value: { kind: 'movie' as const, movie },
          })),
          ...recentSeries.map((series) => ({
            sortAt: series.addedAt,
            id: series.id,
            value: { kind: 'series' as const, series },
          })),
        ],
        HOME_ROW_LIMIT,
      )

      const continueWatching = mergeLatest<ContinueWatchingEntry>(
        [
          ...continueMovies.map((item) => ({
            sortAt: item.progress.updatedAt,
            id: item.movie.id,
            value: { kind: 'movie' as const, item },
          })),
          ...continueEpisodes.map((item) => ({
            sortAt: item.activityAt,
            id: item.episode.id,
            value: { kind: 'episode' as const, item },
          })),
        ],
        HOME_ROW_LIMIT,
      )

      const shelves: MessageInitShape<typeof ShelfSchema>[] = [
        {
          kind: ShelfKind.CONTINUE_WATCHING,
          title: HOME_SHELF_TITLES.continueWatching,
          items: continueWatching.map((entry) =>
            shelfItemToWire(
              { kind: 'continueWatching', entry },
              artUrl,
              imageUrl,
            ),
          ),
        },
        {
          kind: ShelfKind.RECENTLY_ADDED,
          title: HOME_SHELF_TITLES.recentlyAdded,
          items: recentlyAdded.map((entry) =>
            shelfItemToWire(entry, artUrl, imageUrl),
          ),
        },
      ]

      return {
        heroes: recentlyAdded
          .slice(0, HOME_HERO_LIMIT)
          .map((entry) => catalogItemToWire(entry, artUrl)),
        shelves: shelves.filter((shelf) => shelf.items?.length),
      }
    })
  },
}
