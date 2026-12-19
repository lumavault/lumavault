import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { ApiModule } from '#/server/modules.js'

import { createCatalogImageUrlSigner } from './catalog-images.js'
import { createArtUrlSigner, requireCinemaAccess } from './convert.js'
import { buildContinueWatchingShelf } from './home-continue-watching.js'
import { catalogItemToWire, shelfToWire } from './home-convert.js'
import { buildHeroes } from './home-hero.js'
import { buildRecentlyAddedShelf } from './home-recently-added.js'

export const module: ApiModule = {
  name: 'cinema-home',
  rpc(router, ctx) {
    const artUrl = createArtUrlSigner(ctx)
    const imageUrl = createCatalogImageUrlSigner(ctx)

    router.rpc(CinemaService.method.getHome, async (_req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const [continueWatching, recentlyAdded] = await Promise.all([
        buildContinueWatchingShelf(ctx.db, viewer.userId),
        buildRecentlyAddedShelf(ctx.db, viewer.userId),
      ])
      // Display order.
      const shelves = [continueWatching, recentlyAdded]

      return {
        heroes: buildHeroes({ recentlyAdded: recentlyAdded.entries }).map(
          (entry) => catalogItemToWire(entry, artUrl),
        ),
        shelves: shelves
          .filter((shelf) => shelf.entries.length > 0)
          .map((shelf) => shelfToWire(shelf, artUrl, imageUrl)),
      }
    })
  },
}
