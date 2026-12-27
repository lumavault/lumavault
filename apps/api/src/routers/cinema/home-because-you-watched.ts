// Home's Because you watched shelves: library and available outside titles similar to titles the viewer watched.
import { ShelfKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  getHomeOutsideSimilarMovies,
  getHomeOutsideSimilarSeries,
  getHomeSimilarMovies,
  getHomeSimilarSeries,
  type HomeSimilarTitle,
} from '#/data/cinema/similar-title/get-home-similar-titles.js'
import type { OutsideSimilarTitle } from '#/data/cinema/similar-title/types.js'
import { listEnabledSources } from '#/data/cinema/source/get-source.js'
import { getAvailableTitles } from '#/data/cinema/title-availability/get-title-availability.js'
import type { TitleKind, TitleRef } from '#/data/cinema/title.js'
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
import { titleKey, type HomeShelf, type SimilarEntry } from './home-convert.js'

interface Similar {
  position: number
  entry: SimilarEntry
}

/**
 * Loads the seeds once, then every seed's similar titles in a fixed set of queries: library
 * movies and series, outside movies and series, enabled sources and the availability of the
 * outside ones.
 */
export async function buildBecauseYouWatchedShelves(
  db: DbOrTx,
  userId: string,
): Promise<HomeShelf<SimilarEntry>[]> {
  const seeds = await getHomeSeeds(db, {
    userId,
    watchedPositionMs: HOME_WATCHED_POSITION_MS,
    limit: HOME_SEED_LIMIT,
  })
  const options = { userId, seeds: seeds.map((seed) => seed.title) }
  const [movies, series, outsideMovies, outsideSeries, sources] =
    await Promise.all([
      getHomeSimilarMovies(db, options),
      getHomeSimilarSeries(db, options),
      getHomeOutsideSimilarMovies(db, options),
      getHomeOutsideSimilarSeries(db, options),
      listEnabledSources(db),
    ])
  const outside = await availableOutside(
    db,
    sources.length > 0 ? [...outsideMovies, ...outsideSeries] : [],
  )

  const similarBySeed = new Map<string, Similar[]>()
  const add = (seed: TitleRef, position: number, entry: SimilarEntry) => {
    const key = titleKey(seed)
    const list = similarBySeed.get(key) ?? []
    list.push({ position, entry })
    similarBySeed.set(key, list)
  }
  for (const row of movies) {
    add(row.seed, row.position, { kind: 'movie', movie: row.title })
  }
  for (const row of series) {
    add(row.seed, row.position, { kind: 'series', series: row.title })
  }
  for (const row of outside) {
    add(row.seed, row.position, {
      kind: 'outsideTitle',
      title: {
        kind: row.title.kind,
        tmdbId: row.title.tmdbId,
        title: row.title.title,
        overview: row.title.overview,
        releaseYear: row.title.year,
        posterPath: row.title.posterPath,
        backdropPath: row.title.backdropPath,
      },
    })
  }

  const shelves: HomeShelf<SimilarEntry>[] = []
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

// The outside rows whose title was last checked as available, in one read.
async function availableOutside(
  db: DbOrTx,
  rows: HomeSimilarTitle<OutsideSimilarTitle>[],
): Promise<HomeSimilarTitle<OutsideSimilarTitle>[]> {
  const available = new Set(
    (
      await getAvailableTitles(
        db,
        rows.map((row) => row.title),
      )
    ).map((title) => tmdbKey(title.kind, title.tmdbId)),
  )
  return rows.filter((row) =>
    available.has(tmdbKey(row.title.kind, row.title.tmdbId)),
  )
}

function tmdbKey(kind: TitleKind, tmdbId: number): string {
  return `${kind}:${tmdbId}`
}

// Names a title by kind and TMDB ID whichever query found it, so an evicted title counts once
// across seeds and shelves however it is listed.
function similarKey(entry: SimilarEntry): string {
  switch (entry.kind) {
    case 'movie':
      return tmdbKey('movie', entry.movie.tmdbId)
    case 'series':
      return tmdbKey('series', entry.series.tmdbId)
    case 'outsideTitle':
      return tmdbKey(entry.title.kind, entry.title.tmdbId)
  }
}

function isSeed(entry: SimilarEntry, seed: TitleRef): boolean {
  return (
    (entry.kind === 'movie' &&
      seed.kind === 'movie' &&
      entry.movie.id === seed.id) ||
    (entry.kind === 'series' &&
      seed.kind === 'series' &&
      entry.series.id === seed.id)
  )
}

// A seed's similar titles in TMDB order, without the seed itself or repeats, cut to a shelf.
function shelfEntries(seed: TitleRef, similar: Similar[]): SimilarEntry[] {
  const seen = new Set<string>()
  return similar
    .sort((a, b) => a.position - b.position)
    .flatMap(({ entry }) => {
      const key = similarKey(entry)
      if (isSeed(entry, seed) || seen.has(key)) {
        return []
      }
      seen.add(key)
      return [entry]
    })
    .slice(0, HOME_ROW_LIMIT)
}

// Whether two shelves share more than the allowed number of their opening titles.
function opensLike(a: SimilarEntry[], b: SimilarEntry[]): boolean {
  const opening = new Set(a.slice(0, HOME_OPENING_TITLES).map(similarKey))
  const shared = b
    .slice(0, HOME_OPENING_TITLES)
    .filter((entry) => opening.has(similarKey(entry))).length
  return shared > HOME_OPENING_MAX_OVERLAP
}
