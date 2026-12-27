// Home shelf types, the shared newest-first merge, and conversions between CinemaService wire types and the API values.
import type { MessageInitShape } from '@bufbuild/protobuf'
import type {
  CatalogItemSchema,
  ContinueWatchingItemSchema,
  ShelfItemSchema,
  ShelfKind,
  ShelfSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { ContinueWatchingEpisodeRow } from '#/data/cinema/episode/types.js'
import type { TitleListEntry } from '#/data/cinema/get-title-list.js'
import type {
  CatalogMovie,
  ContinueWatchingMovie,
  PlayableMovie,
} from '#/data/cinema/movie/types.js'
import type {
  CatalogSeriesSummary,
  PlayableSeriesSummary,
} from '#/data/cinema/series/types.js'
import type { TitleRef } from '#/data/cinema/title.js'
import type { TmdbSearchResult } from '#/lib/tmdb/index.js'

import type { CatalogImageUrlSigner } from './catalog-images.js'
import {
  catalogSearchResultToWire,
  episodeToWire,
  movieToWire,
  progressToWire,
  seriesSummaryToWire,
  type ArtUrlSigner,
} from './convert.js'

export type CatalogEntry =
  | { kind: 'movie'; movie: PlayableMovie }
  | { kind: 'series'; series: PlayableSeriesSummary }

/** Identifies a movie or series across both kinds, for de-duplicating shelves. */
export function titleKey(title: TitleRef): string {
  return `${title.kind}:${title.id}`
}

/** The titleKey of a catalog entry. */
export function entryKey(entry: CatalogEntry): string {
  return entry.kind === 'movie'
    ? titleKey({ kind: 'movie', id: entry.movie.id })
    : titleKey({ kind: 'series', id: entry.series.id })
}

/** A movie or series summary wrapped as a CinemaService CatalogItem, not available when it has no file. */
export function catalogItemToWire(
  entry: TitleListEntry,
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof CatalogItemSchema> {
  if (entry.kind === 'movie') {
    return {
      item: { case: 'movie', value: movieToWire(entry.movie, artUrl) },
    }
  }
  return {
    item: { case: 'series', value: seriesSummaryToWire(entry.series, artUrl) },
  }
}

export type ContinueWatchingEntry =
  | { kind: 'movie'; item: ContinueWatchingMovie }
  | { kind: 'episode'; item: ContinueWatchingEpisodeRow }

/** An in-progress movie or episode entry, file or not, wrapped as a CinemaService ContinueWatchingItem. */
function continueWatchingItemToWire(
  entry: ContinueWatchingEntry,
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof ContinueWatchingItemSchema> {
  if (entry.kind === 'movie') {
    return {
      item: { case: 'movie', value: movieToWire(entry.item.movie, artUrl) },
      progress: progressToWire(entry.item.progress),
    }
  }
  return {
    item: {
      case: 'episode',
      value: {
        seriesId: entry.item.seriesId,
        seriesTitle: entry.item.seriesTitle,
        seriesPosterUrl: artUrl(entry.item.seriesPosterObjectId),
        seriesBackdropUrl: artUrl(entry.item.seriesBackdropObjectId),
        episode: episodeToWire(entry.item.episode, artUrl),
      },
    },
    progress: entry.item.progress
      ? progressToWire(entry.item.progress)
      : undefined,
  }
}

export type OutsideTitleEntry = {
  kind: 'outsideTitle'
  title: TmdbSearchResult
  libraryId?: string
}

export type ShelfEntry =
  | { kind: 'movie'; movie: CatalogMovie }
  | { kind: 'series'; series: CatalogSeriesSummary }
  | OutsideTitleEntry
  | { kind: 'continueWatching'; entry: ContinueWatchingEntry }

/** A Because you watched shelf entry: a playable library title or an available outside one. */
export type SimilarEntry = CatalogEntry | OutsideTitleEntry

/** One Home shelf as a shelf builder returns it, before conversion to the wire. */
export interface HomeShelf<E extends ShelfEntry = ShelfEntry> {
  kind: ShelfKind
  title: string
  entries: E[]
  /** Set only on genre shelves. */
  genreId?: string
  /** Set only on Because you watched shelves. */
  watchedTitle?: TitleRef
}

/** Entries from several queries, newest first with ties broken by ID, cut to limit. */
export function mergeLatest<T>(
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

/** A built Home shelf wrapped as a CinemaService Shelf. */
export function shelfToWire(
  shelf: HomeShelf,
  artUrl: ArtUrlSigner,
  imageUrl: CatalogImageUrlSigner,
): MessageInitShape<typeof ShelfSchema> {
  return {
    kind: shelf.kind,
    title: shelf.title,
    genreId: shelf.genreId,
    watchedTitle: shelf.watchedTitle && {
      target:
        shelf.watchedTitle.kind === 'movie'
          ? { case: 'movieId', value: shelf.watchedTitle.id }
          : { case: 'seriesId', value: shelf.watchedTitle.id },
    },
    items: shelf.entries.map((entry) =>
      shelfItemToWire(entry, artUrl, imageUrl),
    ),
  }
}

/** One Home shelf entry, file or not, wrapped as a CinemaService ShelfItem. */
export function shelfItemToWire(
  entry: ShelfEntry,
  artUrl: ArtUrlSigner,
  imageUrl: CatalogImageUrlSigner,
): MessageInitShape<typeof ShelfItemSchema> {
  switch (entry.kind) {
    case 'movie':
      return {
        item: { case: 'movie', value: movieToWire(entry.movie, artUrl) },
      }
    case 'series':
      return {
        item: {
          case: 'series',
          value: seriesSummaryToWire(entry.series, artUrl),
        },
      }
    case 'outsideTitle':
      return {
        item: {
          case: 'outsideTitle',
          value: catalogSearchResultToWire(
            entry.title,
            entry.libraryId,
            imageUrl,
          ),
        },
      }
    case 'continueWatching':
      return {
        item: {
          case: 'continueWatching',
          value: continueWatchingItemToWire(entry.entry, artUrl),
        },
      }
  }
}
