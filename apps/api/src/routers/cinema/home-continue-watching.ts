// Home's Continue Watching shelf: the caller's in-progress movies and next episodes, latest first.
import { ShelfKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getContinueWatchingEpisodes } from '#/data/cinema/episode/get-episode.js'
import { getContinueWatchingMovies } from '#/data/cinema/movie/get-home-movies.js'
import type { DbOrTx } from '#/db/index.js'

import { HOME_ROW_LIMIT, HOME_SHELF_TITLES } from './constants.js'
import {
  mergeLatest,
  type ContinueWatchingEntry,
  type HomeShelf,
} from './home-convert.js'

export async function buildContinueWatchingShelf(
  db: DbOrTx,
  userId: string,
): Promise<HomeShelf> {
  const options = { userId, limit: HOME_ROW_LIMIT }
  const [movies, episodes] = await Promise.all([
    getContinueWatchingMovies(db, options),
    getContinueWatchingEpisodes(db, options),
  ])
  const entries = mergeLatest<ContinueWatchingEntry>(
    [
      ...movies.map((item) => ({
        sortAt: item.progress.updatedAt,
        id: item.movie.id,
        value: { kind: 'movie' as const, item },
      })),
      ...episodes.map((item) => ({
        sortAt: item.activityAt,
        id: item.episode.id,
        value: { kind: 'episode' as const, item },
      })),
    ],
    HOME_ROW_LIMIT,
  )
  return {
    kind: ShelfKind.CONTINUE_WATCHING,
    title: HOME_SHELF_TITLES.continueWatching,
    entries: entries.map((entry) => ({ kind: 'continueWatching', entry })),
  }
}
