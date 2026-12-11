// Conversions for the Home RPC between CinemaService wire types and the API's own values.
import type { MessageInitShape } from '@bufbuild/protobuf'
import type {
  CatalogItemSchema,
  ContinueWatchingItemSchema,
  ShelfItemSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { ContinueWatchingEpisodeRow } from '#/data/cinema/episode/types.js'
import type {
  CatalogMovie,
  ContinueWatchingMovie,
  PlayableMovie,
} from '#/data/cinema/movie/types.js'
import type {
  CatalogSeriesSummary,
  PlayableSeriesSummary,
} from '#/data/cinema/series/types.js'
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

/** A movie or series summary wrapped as a CinemaService CatalogItem. */
export function catalogItemToWire(
  entry:
    | { kind: 'movie'; movie: PlayableMovie }
    | { kind: 'series'; series: PlayableSeriesSummary },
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

type ContinueWatchingEntry =
  | { kind: 'movie'; item: ContinueWatchingMovie }
  | { kind: 'episode'; item: ContinueWatchingEpisodeRow }

/** An in-progress movie or episode entry, file or not, wrapped as a CinemaService ContinueWatchingItem. */
export function continueWatchingItemToWire(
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

/** One Home shelf entry, file or not, wrapped as a CinemaService ShelfItem. */
export function shelfItemToWire(
  entry:
    | { kind: 'movie'; movie: CatalogMovie }
    | { kind: 'series'; series: CatalogSeriesSummary }
    | { kind: 'outsideTitle'; title: TmdbSearchResult; libraryId?: string }
    | { kind: 'continueWatching'; entry: ContinueWatchingEntry },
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
