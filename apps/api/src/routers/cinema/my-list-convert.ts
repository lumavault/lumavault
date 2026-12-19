// Conversions for the My List RPCs between CinemaService wire types and the API's own values.
import type { MessageInitShape } from '@bufbuild/protobuf'
import type {
  GetMyListIdsResponseSchema,
  MyListItemSchema,
  TmdbTitleRef,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { CatalogMovie } from '#/data/cinema/movie/types.js'
import type { MyListEntry, MyListTitle } from '#/data/cinema/my-list/types.js'
import type { CatalogSeriesSummary } from '#/data/cinema/series/types.js'
import { parseInput, tmdbTitleRefSchema } from '#/lib/validation.js'

import {
  movieToWire,
  seriesSummaryToWire,
  type ArtUrlSigner,
} from './convert.js'

const myListTitleSchema = tmdbTitleRefSchema('title')

/** Validates the TmdbTitleRef of an add or remove request into the saved title's key. */
export function myListTitleFromWire(
  ref: TmdbTitleRef | undefined,
): MyListTitle {
  return parseInput(myListTitleSchema, ref)
}

/** The caller's saved titles, in the library or not, split into movie and series TMDB IDs. */
export function myListIdsToWire(
  saves: MyListTitle[],
): MessageInitShape<typeof GetMyListIdsResponseSchema> {
  const idsOf = (kind: MyListTitle['kind']) =>
    saves.filter((s) => s.kind === kind).map((s) => s.tmdbId)
  return { movieTmdbIds: idsOf('movie'), seriesTmdbIds: idsOf('series') }
}

/** A page of My List rows as MyListItems in row order, skipping rows with no library title. */
export function myListItemsToWire(
  entries: MyListEntry[],
  movies: CatalogMovie[],
  series: CatalogSeriesSummary[],
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof MyListItemSchema>[] {
  const moviesByTmdbId = new Map(movies.map((m) => [m.tmdbId, m]))
  const seriesByTmdbId = new Map(series.map((s) => [s.tmdbId, s]))
  return entries.flatMap(
    ({ title }): MessageInitShape<typeof MyListItemSchema>[] => {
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
