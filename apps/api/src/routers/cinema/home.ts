import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { ApiModule } from '#/server/modules.js'

import { createCatalogImageUrlSigner } from './catalog-images.js'
import { createArtUrlSigner, requireCinemaAccess } from './convert.js'
import { buildBecauseYouWatchedShelves } from './home-because-you-watched.js'
import { buildContinueWatchingShelf } from './home-continue-watching.js'
import { catalogItemToWire, shelfToWire } from './home-convert.js'
import { buildGenreShelves } from './home-genres.js'
import { buildHeroes } from './home-hero.js'
import { buildMyListShelf } from './home-my-list.js'
import { buildRecentlyAddedShelf } from './home-recently-added.js'

export const module: ApiModule = {
  name: 'cinema-home',
  rpc(router, ctx) {
    const artUrl = createArtUrlSigner(ctx)
    const imageUrl = createCatalogImageUrlSigner(ctx)

    router.rpc(CinemaService.method.getHome, async (_req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const [
        continueWatching,
        myList,
        recentlyAdded,
        becauseYouWatched,
        genres,
      ] = await Promise.all([
        buildContinueWatchingShelf(ctx.db, viewer.userId),
        buildMyListShelf(ctx.db, viewer.userId),
        buildRecentlyAddedShelf(ctx.db, viewer.userId),
        buildBecauseYouWatchedShelves(ctx.db, viewer.userId),
        buildGenreShelves(ctx.db, viewer.userId),
      ])
      // Display order.
      const shelves = [
        continueWatching,
        myList,
        recentlyAdded,
        ...becauseYouWatched,
        ...genres,
      ]
      const heroes = buildHeroes({
        recentlyAdded: recentlyAdded.entries,
        myList: myList.entries,
        becauseYouWatched: becauseYouWatched[0]?.entries ?? [],
        genre: genres[0]?.entries ?? [],
      })

      return {
        heroes: heroes.map((entry) => catalogItemToWire(entry, artUrl)),
        shelves: shelves
          .filter((shelf) => shelf.entries.length > 0)
          .map((shelf) => shelfToWire(shelf, artUrl, imageUrl)),
      }
    })
  },
}
