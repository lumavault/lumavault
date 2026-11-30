import { create, type MessageInitShape } from '@bufbuild/protobuf'
import {
  CatalogItemSchema,
  ContinueWatchingItemSchema,
  EpisodeSchema,
  GetHomeResponseSchema,
  MovieSchema,
  SeriesSummarySchema,
  WatchProgressSchema,
  type CatalogItem,
  type ContinueWatchingItem,
  type GetHomeResponse,
  type Movie,
  type SeriesSummary,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

export function makeMovie(
  init: MessageInitShape<typeof MovieSchema> & { id: string; title: string },
): Movie {
  return create(MovieSchema, {
    overview: `${init.title} overview.`,
    releaseYear: 2016,
    runtimeMinutes: 116,
    posterUrl: `https://art.test/${init.id}/poster`,
    backdropUrl: `https://art.test/${init.id}/backdrop`,
    ...init,
  })
}

export function makeSeries(
  init: MessageInitShape<typeof SeriesSummarySchema> & {
    id: string
    title: string
  },
): SeriesSummary {
  return create(SeriesSummarySchema, {
    overview: `${init.title} overview.`,
    firstAirYear: 2022,
    totalEpisodeCount: 9,
    posterUrl: `https://art.test/${init.id}/poster`,
    backdropUrl: `https://art.test/${init.id}/backdrop`,
    ...init,
  })
}

export function movieItem(movie: Movie): CatalogItem {
  return create(CatalogItemSchema, { item: { case: 'movie', value: movie } })
}

export function seriesItem(series: SeriesSummary): CatalogItem {
  return create(CatalogItemSchema, { item: { case: 'series', value: series } })
}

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
  episode: { id: string; season: number; episode: number; title: string },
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
