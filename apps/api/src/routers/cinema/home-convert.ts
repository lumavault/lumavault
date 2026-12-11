// Conversions for the Home RPC between CinemaService wire types and the API's own values.
import type { MessageInitShape } from '@bufbuild/protobuf'
import type {
  CatalogItemSchema,
  ContinueWatchingItemSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { ContinueWatchingEpisodeRow } from '#/data/cinema/episode/types.js'
import type {
  ContinueWatchingMovie,
  PlayableMovie,
} from '#/data/cinema/movie/types.js'
import type { PlayableSeriesSummary } from '#/data/cinema/series/types.js'

import {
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

/** An in-progress movie or episode entry, file or not, wrapped as a CinemaService ContinueWatchingItem. */
export function continueWatchingItemToWire(
  entry:
    | { kind: 'movie'; item: ContinueWatchingMovie }
    | { kind: 'episode'; item: ContinueWatchingEpisodeRow },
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
