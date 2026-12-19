// Conversions for the My List RPCs between CinemaService wire types and the API's own values.
import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import type {
  CatalogItemSchema,
  GetMyListIdsResponseSchema,
  TitleRef,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { CatalogMovie } from '#/data/cinema/movie/types.js'
import type { MyListEntry, MyListTitle } from '#/data/cinema/my-list/types.js'
import type { CatalogSeriesSummary } from '#/data/cinema/series/types.js'
import { parseInput, requiredUuidSchema } from '#/lib/validation.js'
import { z } from 'zod'

import {
  movieToWire,
  seriesSummaryToWire,
  type ArtUrlSigner,
} from './convert.js'

const titleRefSchema = z.discriminatedUnion(
  'case',
  [
    z.object({
      case: z.literal('movieId'),
      value: requiredUuidSchema('movie_id'),
    }),
    z.object({
      case: z.literal('seriesId'),
      value: requiredUuidSchema('series_id'),
    }),
  ],
  { error: 'title movie_id or series_id is required' },
)

/** Validates a TitleRef from a request into a movie or series target. */
export function titleRefFromWire(ref: TitleRef | undefined): MyListTitle {
  const target = parseInput(titleRefSchema, ref?.target)
  return target.case === 'movieId'
    ? { kind: 'movie', id: target.value }
    : { kind: 'series', id: target.value }
}

/** NotFound error naming the missing movie or series. */
export function titleNotFoundError(title: MyListTitle): ConnectError {
  return new ConnectError(
    title.kind === 'movie' ? 'movie not found' : 'series not found',
    Code.NotFound,
  )
}

/** The caller's saved titles split into movie and series IDs. */
export function myListIdsToWire(
  titles: MyListTitle[],
): MessageInitShape<typeof GetMyListIdsResponseSchema> {
  return {
    movieIds: titles.filter((t) => t.kind === 'movie').map((t) => t.id),
    seriesIds: titles.filter((t) => t.kind === 'series').map((t) => t.id),
  }
}

/** A page of My List rows as CatalogItems in row order, skipping rows whose title was not loaded. */
export function myListItemsToWire(
  entries: MyListEntry[],
  movies: CatalogMovie[],
  series: CatalogSeriesSummary[],
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof CatalogItemSchema>[] {
  const moviesById = new Map(movies.map((m) => [m.id, m]))
  const seriesById = new Map(series.map((s) => [s.id, s]))
  return entries.flatMap(
    ({ title }): MessageInitShape<typeof CatalogItemSchema>[] => {
      if (title.kind === 'movie') {
        const movie = moviesById.get(title.id)
        return movie
          ? [{ item: { case: 'movie', value: movieToWire(movie, artUrl) } }]
          : []
      }
      const found = seriesById.get(title.id)
      return found
        ? [
            {
              item: {
                case: 'series',
                value: seriesSummaryToWire(found, artUrl),
              },
            },
          ]
        : []
    },
  )
}
