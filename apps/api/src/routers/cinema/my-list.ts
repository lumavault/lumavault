import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getMyListMovies } from '#/data/cinema/movie/get-my-list-movies.js'
import { addToMyList } from '#/data/cinema/my-list/create-my-list.js'
import { removeFromMyList } from '#/data/cinema/my-list/delete-my-list.js'
import {
  getMyListPage,
  getMyListSaves,
  getMyListTitleByLibraryId,
} from '#/data/cinema/my-list/get-my-list.js'
import { getMyListSeries } from '#/data/cinema/series/get-my-list-series.js'
import { paged } from '#/lib/paging.js'
import type { ApiModule } from '#/server/modules.js'

import { createArtUrlSigner, requireCinemaAccess } from './convert.js'
import {
  myListIdsToWire,
  myListItemsToWire,
  titleNotFoundError,
  titleRefFromWire,
} from './my-list-convert.js'
import { assertUuidCursor } from './title-list-convert.js'

export const module: ApiModule = {
  name: 'cinema-my-list',
  rpc(router, ctx) {
    const artUrl = createArtUrlSigner(ctx)

    router.rpc(CinemaService.method.addToMyList, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const ref = titleRefFromWire(req.title)
      const title = await getMyListTitleByLibraryId(ctx.db, ref.kind, ref.id)
      if (!title) {
        throw titleNotFoundError(ref)
      }
      await addToMyList(ctx.db, viewer.userId, title)
      return {}
    })

    router.rpc(CinemaService.method.removeFromMyList, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const ref = titleRefFromWire(req.title)
      const title = await getMyListTitleByLibraryId(ctx.db, ref.kind, ref.id)
      if (title) {
        await removeFromMyList(ctx.db, viewer.userId, title)
      }
      return {}
    })

    router.rpc(CinemaService.method.listMyList, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const { rows, nextPageToken } = await paged(
        req,
        (after, limit) => {
          assertUuidCursor(after)
          return getMyListPage(ctx.db, { userId: viewer.userId, after, limit })
        },
        (entry) => ({ createdAt: entry.addedAt, id: entry.id }),
      )
      const idsOf = (kind: 'movie' | 'series') =>
        rows.filter((r) => r.title.kind === kind).map((r) => r.title.tmdbId)
      const [movies, series] = await Promise.all([
        getMyListMovies(ctx.db, idsOf('movie'), viewer.userId),
        getMyListSeries(ctx.db, idsOf('series'), viewer.userId),
      ])
      return {
        items: myListItemsToWire(rows, movies, series, artUrl),
        nextPageToken,
      }
    })

    router.rpc(CinemaService.method.getMyListIds, async (_req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      return myListIdsToWire(await getMyListSaves(ctx.db, viewer.userId))
    })
  },
}
