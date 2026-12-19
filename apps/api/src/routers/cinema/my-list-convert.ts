// Conversions for the My List RPCs between CinemaService wire types and the API's own values.
import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import type {
  CatalogItemSchema,
  GetMyListIdsResponseSchema,
  TitleRef,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { CatalogMovie } from '#/data/cinema/movie/types.js'
import type { MyListEntry, MyListSave } from '#/data/cinema/my-list/types.js'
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

/** A library movie or series named by its ID, as the wire names My List titles today. */
export interface LibraryTitleRef {
  kind: 'movie' | 'series'
  id: string
}

/** Validates a TitleRef from a request into a movie or series target. */
export function titleRefFromWire(ref: TitleRef | undefined): LibraryTitleRef {
  const target = parseInput(titleRefSchema, ref?.target)
  return target.case === 'movieId'
    ? { kind: 'movie', id: target.value }
    : { kind: 'series', id: target.value }
}

/** NotFound error naming the missing movie or series. */
export function titleNotFoundError(title: LibraryTitleRef): ConnectError {
  return new ConnectError(
    title.kind === 'movie' ? 'movie not found' : 'series not found',
    Code.NotFound,
  )
}

/** The caller's saved library titles split into movie and series IDs, skipping outside saves. */
export function myListIdsToWire(
  saves: MyListSave[],
): MessageInitShape<typeof GetMyListIdsResponseSchema> {
  const idsOf = (kind: MyListSave['kind']) =>
    saves.flatMap((s) =>
      s.kind === kind && s.libraryId !== null ? [s.libraryId] : [],
    )
  return { movieIds: idsOf('movie'), seriesIds: idsOf('series') }
}

/** A page of My List rows as CatalogItems in row order, skipping rows with no library title. */
export function myListItemsToWire(
  entries: MyListEntry[],
  movies: CatalogMovie[],
  series: CatalogSeriesSummary[],
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof CatalogItemSchema>[] {
  const moviesByTmdbId = new Map(movies.map((m) => [m.tmdbId, m]))
  const seriesByTmdbId = new Map(series.map((s) => [s.tmdbId, s]))
  return entries.flatMap(
    ({ title }): MessageInitShape<typeof CatalogItemSchema>[] => {
      if (title.kind === 'movie') {
        const movie = moviesByTmdbId.get(title.tmdbId)
        return movie
          ? [{ item: { case: 'movie', value: movieToWire(movie, artUrl) } }]
          : []
      }
      const found = seriesByTmdbId.get(title.tmdbId)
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
