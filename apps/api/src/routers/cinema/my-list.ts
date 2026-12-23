import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getMoviesByTmdbIds } from '#/data/cinema/movie/get-movie.js'
import { addToMyList } from '#/data/cinema/my-list/create-my-list.js'
import { removeFromMyList } from '#/data/cinema/my-list/delete-my-list.js'
import {
  getMyListPage,
  getMyListTitles,
} from '#/data/cinema/my-list/get-my-list.js'
import type { MyListTitle } from '#/data/cinema/my-list/types.js'
import { getMyListSeries } from '#/data/cinema/series/get-my-list-series.js'
import { getStoredSimilarTitleBasics } from '#/data/cinema/similar-title/get-similar-title.js'
import type { SimilarTitleBasics } from '#/data/cinema/similar-title/types.js'
import { log } from '#/lib/logger.js'
import { paged } from '#/lib/paging.js'
import { TmdbError } from '#/lib/tmdb/index.js'
import { queueSavedTitle } from '#/routers/cinema-sources/auto-queue.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import { getOutsideTitle } from '#/services/cinema-titles/index.js'

import { createCatalogImageUrlSigner } from './catalog-images.js'
import { MY_LIST_OUTSIDE_READS_AT_ONCE } from './constants.js'
import { createArtUrlSigner, requireCinemaAccess } from './convert.js'
import {
  myListIdsToWire,
  myListItemsToWire,
  myListKey,
  myListTitleFromWire,
} from './my-list-convert.js'
import { assertUuidCursor } from './title-list-convert.js'

// The basics of a save outside the library: a stored similar title first, else TMDB, never
// stored. Null when TMDB does not know the title or cannot be reached, so the row lists title-only.
async function outsideBasics(
  ctx: Pick<ModuleContext, 'db' | 'tmdb'>,
  title: MyListTitle,
): Promise<SimilarTitleBasics | null> {
  const stored = await getStoredSimilarTitleBasics(
    ctx.db,
    title.kind,
    title.tmdbId,
  )
  if (stored) {
    return stored
  }
  try {
    const found = await getOutsideTitle(ctx, title.kind, title.tmdbId)
    return found?.basics ?? null
  } catch (err) {
    if (err instanceof TmdbError) {
      return null
    }
    throw err
  }
}

// The basics of each outside save by key, reading at most MY_LIST_OUTSIDE_READS_AT_ONCE at a
// time so a page of outside saves does not flood TMDB.
async function outsideBasicsByKey(
  ctx: Pick<ModuleContext, 'db' | 'tmdb'>,
  titles: MyListTitle[],
): Promise<Map<string, SimilarTitleBasics | null>> {
  const found = new Map<string, SimilarTitleBasics | null>()
  let next = 0
  const reader = async () => {
    while (next < titles.length) {
      const title = titles[next++]!
      found.set(myListKey(title), await outsideBasics(ctx, title))
    }
  }
  const readers = Math.min(MY_LIST_OUTSIDE_READS_AT_ONCE, titles.length)
  await Promise.all(Array.from({ length: readers }, reader))
  return found
}

export const module: ApiModule = {
  name: 'cinema-my-list',
  rpc(router, ctx) {
    const artUrl = createArtUrlSigner(ctx)
    const imageUrl = createCatalogImageUrlSigner(ctx)

    router.rpc(CinemaService.method.addToMyList, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const title = myListTitleFromWire(req.title)
      const added = await addToMyList(ctx.db, viewer.userId, title)
      // Queued before the reply so the title page shows the request at once. A failure is
      // logged and never costs the viewer their save.
      if (added) {
        await queueSavedTitle(ctx, viewer.userId, title).catch((err: unknown) =>
          log().error(
            { err, kind: title.kind, tmdb_id: title.tmdbId },
            'failed to queue a title saved to My List',
          ),
        )
      }
      return {}
    })

    router.rpc(CinemaService.method.removeFromMyList, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      await removeFromMyList(
        ctx.db,
        viewer.userId,
        myListTitleFromWire(req.title),
      )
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
        getMoviesByTmdbIds(ctx.db, idsOf('movie'), viewer.userId),
        getMyListSeries(ctx.db, idsOf('series'), viewer.userId),
      ])
      const inLibrary = new Set([
        ...movies.map((m) => myListKey({ kind: 'movie', tmdbId: m.tmdbId })),
        ...series.map((s) => myListKey({ kind: 'series', tmdbId: s.tmdbId })),
      ])
      const outside = await outsideBasicsByKey(
        ctx,
        rows.map((r) => r.title).filter((t) => !inLibrary.has(myListKey(t))),
      )
      return {
        items: myListItemsToWire(rows, { movies, series }, outside, {
          artUrl,
          imageUrl,
        }),
        nextPageToken,
      }
    })

    router.rpc(CinemaService.method.getMyListIds, async (_req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      return myListIdsToWire(await getMyListTitles(ctx.db, viewer.userId))
    })
  },
}
