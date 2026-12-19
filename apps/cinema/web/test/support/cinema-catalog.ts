import { create, type MessageInitShape } from '@bufbuild/protobuf'
import {
  CatalogItemSchema,
  MovieSchema,
  SeriesSummarySchema,
  type CatalogItem,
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
    available: true,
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
    available: true,
    ...init,
  })
}

export function movieItem(movie: Movie): CatalogItem {
  return create(CatalogItemSchema, { item: { case: 'movie', value: movie } })
}

export function seriesItem(series: SeriesSummary): CatalogItem {
  return create(CatalogItemSchema, { item: { case: 'series', value: series } })
}
