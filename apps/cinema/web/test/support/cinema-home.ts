import { create, type MessageInitShape } from '@bufbuild/protobuf'
import {
  ContinueWatchingItemSchema,
  EpisodeSchema,
  GetHomeResponseSchema,
  WatchProgressSchema,
  type ContinueWatchingItem,
  type GetHomeResponse,
  type Movie,
  type SeriesSummary,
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

export function makeHome(
  init: MessageInitShape<typeof GetHomeResponseSchema> = {},
): GetHomeResponse {
  return create(GetHomeResponseSchema, init)
}
