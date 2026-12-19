import { create, type MessageInitShape } from '@bufbuild/protobuf'
import {
  ContinueWatchingItemSchema,
  EpisodeSchema,
  GetHomeResponseSchema,
  ShelfItemSchema,
  ShelfKind,
  ShelfSchema,
  WatchProgressSchema,
  type ContinueWatchingItem,
  type GetHomeResponse,
  type Movie,
  type SeriesSummary,
  type Shelf,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

function halfWatched() {
  return create(WatchProgressSchema, {
    positionMs: 30_000n,
    durationMs: 60_000n,
  })
}

export function continueMovie(movie: Movie): ContinueWatchingItem {
  return create(ContinueWatchingItemSchema, {
    item: { case: 'movie', value: movie },
    progress: halfWatched(),
  })
}

export function continueEpisode(
  series: SeriesSummary,
  episode: {
    id: string
    season: number
    episode: number
    title: string
    available?: boolean
  },
): ContinueWatchingItem {
  return create(ContinueWatchingItemSchema, {
    item: {
      case: 'episode',
      value: {
        seriesId: series.id,
        seriesTitle: series.title,
        seriesPosterUrl: series.posterUrl,
        seriesBackdropUrl: series.backdropUrl,
        episode: create(EpisodeSchema, {
          id: episode.id,
          seasonNumber: episode.season,
          episodeNumber: episode.episode,
          title: episode.title,
          available: episode.available ?? true,
        }),
      },
    },
    progress: halfWatched(),
  })
}

function toShelfItem(
  entry: Movie | SeriesSummary | ContinueWatchingItem,
): MessageInitShape<typeof ShelfItemSchema> {
  switch (entry.$typeName) {
    case 'lumavault.cinema.v1.Movie':
      return { item: { case: 'movie', value: entry } }
    case 'lumavault.cinema.v1.SeriesSummary':
      return { item: { case: 'series', value: entry } }
    case 'lumavault.cinema.v1.ContinueWatchingItem':
      return { item: { case: 'continueWatching', value: entry } }
  }
}

export function makeShelf(
  kind: ShelfKind,
  title: string,
  entries: (Movie | SeriesSummary | ContinueWatchingItem)[],
): Shelf {
  return create(ShelfSchema, { kind, title, items: entries.map(toShelfItem) })
}

export function continueWatchingShelf(entries: ContinueWatchingItem[]): Shelf {
  return makeShelf(ShelfKind.CONTINUE_WATCHING, 'Continue Watching', entries)
}

export function recentlyAddedShelf(entries: (Movie | SeriesSummary)[]): Shelf {
  return makeShelf(ShelfKind.RECENTLY_ADDED, 'Recently Added', entries)
}

export function makeHome(
  init: MessageInitShape<typeof GetHomeResponseSchema> = {},
): GetHomeResponse {
  return create(GetHomeResponseSchema, init)
}
