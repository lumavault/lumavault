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
import type { SimilarTitleBasics } from '#/data/cinema/similar-title/types.js'
import { parseInput, tmdbTitleRefSchema } from '#/lib/validation.js'

import type { CatalogImageUrlSigner } from './catalog-images.js'
import {
  catalogSearchResultToWire,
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

/** The key of a saved title in maps of a page's titles, apart by kind. */
export function myListKey(title: MyListTitle): string {
  return `${title.kind}:${title.tmdbId}`
}

// A save outside the library as a CatalogSearchResult. With no basics it is title-only: just its
// kind and TMDB ID.
function outsideItemToWire(
  title: MyListTitle,
  basics: SimilarTitleBasics | null,
  imageUrl: CatalogImageUrlSigner,
): MessageInitShape<typeof MyListItemSchema> {
  const value = catalogSearchResultToWire(
    {
      ...title,
      title: basics?.title ?? '',
      overview: basics?.overview ?? '',
      releaseYear: basics?.year ?? null,
      posterPath: basics?.posterPath ?? null,
      backdropPath: basics?.backdropPath ?? null,
    },
    undefined,
    imageUrl,
  )
  return { item: { case: 'outsideTitle', value } }
}

/**
 * A page of My List rows as MyListItems in row order. A row with a library title is a movie or
 * series; any other row is an outside title, with its basics from outside when known.
 */
export function myListItemsToWire(
  entries: MyListEntry[],
  library: { movies: CatalogMovie[]; series: CatalogSeriesSummary[] },
  outside: Map<string, SimilarTitleBasics | null>,
  urls: { artUrl: ArtUrlSigner; imageUrl: CatalogImageUrlSigner },
): MessageInitShape<typeof MyListItemSchema>[] {
  const moviesByTmdbId = new Map(library.movies.map((m) => [m.tmdbId, m]))
  const seriesByTmdbId = new Map(library.series.map((s) => [s.tmdbId, s]))
  return entries.map(({ title }): MessageInitShape<typeof MyListItemSchema> => {
    const movie =
      title.kind === 'movie' ? moviesByTmdbId.get(title.tmdbId) : undefined
    if (movie) {
      return { item: { case: 'movie', value: movieToWire(movie, urls.artUrl) } }
    }
    const series =
      title.kind === 'series' ? seriesByTmdbId.get(title.tmdbId) : undefined
    if (series) {
      return {
        item: {
          case: 'series',
          value: seriesSummaryToWire(series, urls.artUrl),
        },
      }
    }
    return outsideItemToWire(
      title,
      outside.get(myListKey(title)) ?? null,
      urls.imageUrl,
    )
  })
}
