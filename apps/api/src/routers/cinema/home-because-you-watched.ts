// Home's Because you watched shelves: library titles similar to titles the viewer watched.
import { ShelfKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  getHomeSimilarMovies,
  getHomeSimilarSeries,
} from '#/data/cinema/similar-title/get-home-similar-titles.js'
import type { TitleRef } from '#/data/cinema/title.js'
import { getHomeSeeds } from '#/data/cinema/watch-progress/get-home-seeds.js'
import type { DbOrTx } from '#/db/index.js'

import {
  HOME_BECAUSE_YOU_WATCHED_SHELVES,
  HOME_MIN_SHELF_TITLES,
  HOME_OPENING_MAX_OVERLAP,
  HOME_OPENING_TITLES,
  HOME_ROW_LIMIT,
  HOME_SEED_LIMIT,
  HOME_SHELF_TITLES,
  HOME_WATCHED_POSITION_MS,
} from './constants.js'
import { entryKey, type CatalogEntry, type HomeShelf } from './home-convert.js'

const titleKey = (title: TitleRef) => `${title.kind}:${title.id}`

// Loads the seeds once, then every seed's similar titles in one movie and one series query.
export async function buildBecauseYouWatchedShelves(
  db: DbOrTx,
  userId: string,
): Promise<HomeShelf<CatalogEntry>[]> {
  const seeds = await getHomeSeeds(db, {
    userId,
    watchedPositionMs: HOME_WATCHED_POSITION_MS,
    limit: HOME_SEED_LIMIT,
  })
  const options = { userId, seeds: seeds.map((seed) => seed.title) }
  const [movies, series] = await Promise.all([
    getHomeSimilarMovies(db, options),
    getHomeSimilarSeries(db, options),
  ])
  const similarBySeed = new Map<
    string,
    { position: number; entry: CatalogEntry }[]
  >()
  const add = (seed: TitleRef, position: number, entry: CatalogEntry) => {
    const key = titleKey(seed)
    similarBySeed.set(key, [
      ...(similarBySeed.get(key) ?? []),
      { position, entry },
    ])
  }
  for (const row of movies) {
    add(row.seed, row.position, { kind: 'movie', movie: row.title })
  }
  for (const row of series) {
    add(row.seed, row.position, { kind: 'series', series: row.title })
  }

  const shelves: HomeShelf<CatalogEntry>[] = []
  for (const seed of seeds) {
    if (shelves.length === HOME_BECAUSE_YOU_WATCHED_SHELVES) {
      break
    }
    const entries = shelfEntries(
      seed.title,
      similarBySeed.get(titleKey(seed.title)) ?? [],
    )
    if (
      entries.length < HOME_MIN_SHELF_TITLES ||
      shelves.some((shelf) => opensLike(shelf.entries, entries))
    ) {
      continue
    }
    shelves.push({
      kind: ShelfKind.BECAUSE_YOU_WATCHED,
      title: HOME_SHELF_TITLES.becauseYouWatched(seed.name),
      watchedTitle: seed.title,
      entries,
    })
  }
  return shelves
}

// A seed's similar titles in TMDB order, without the seed itself or repeats, cut to a shelf.
function shelfEntries(
  seed: TitleRef,
  similar: { position: number; entry: CatalogEntry }[],
): CatalogEntry[] {
  const seen = new Set([titleKey(seed)])
  return similar
    .sort((a, b) => a.position - b.position)
    .flatMap(({ entry }) => {
      const key = entryKey(entry)
      if (seen.has(key)) {
        return []
      }
      seen.add(key)
      return [entry]
    })
    .slice(0, HOME_ROW_LIMIT)
}

// Whether two shelves share more than the allowed number of their opening titles.
function opensLike(a: CatalogEntry[], b: CatalogEntry[]): boolean {
  const opening = new Set(a.slice(0, HOME_OPENING_TITLES).map(entryKey))
  const shared = b
    .slice(0, HOME_OPENING_TITLES)
    .filter((entry) => opening.has(entryKey(entry))).length
  return shared > HOME_OPENING_MAX_OVERLAP
}
