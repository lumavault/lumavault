import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  CinemaService,
  type SearchTitlesResponseSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  getTitlesPage,
  type TitleListEntry,
} from '#/data/cinema/get-title-list.js'
import { getMoviesByTmdbIds } from '#/data/cinema/movie/get-movie.js'
import { getCreditedPeopleByName } from '#/data/cinema/person/get-person.js'
import { getSeriesByTmdbIds } from '#/data/cinema/series/get-series.js'
import {
  TmdbError,
  type TmdbMediaKind,
  type TmdbSearchResult,
} from '#/lib/tmdb/index.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import { resolveTmdb } from '#/services/cinema-library/index.js'

import { createCatalogImageUrlSigner } from './catalog-images.js'
import {
  SEARCH_LIBRARY_EXTRAS,
  SEARCH_MIN_QUERY_LENGTH,
  SEARCH_PERSON_PROBE,
} from './constants.js'
import {
  catalogKindFromWire,
  catalogSearchResultToWire,
  createArtUrlSigner,
  requireCinemaAccess,
  type ArtUrlSigner,
} from './convert.js'
import { catalogItemToWire } from './home-convert.js'
import { personToWire } from './title-page-convert.js'

type SearchTitlesResponse = MessageInitShape<typeof SearchTitlesResponseSchema>

// Library cards use CatalogItem's movie and series cases, which SearchItem shares.
function libraryItem(entry: TitleListEntry, artUrl: ArtUrlSigner) {
  return { item: catalogItemToWire(entry, artUrl).item }
}

const titleKey = (kind: TmdbMediaKind, tmdbId: number) => `${kind}:${tmdbId}`

function entryKey(entry: TitleListEntry): string {
  return entry.kind === 'movie'
    ? titleKey('movie', entry.movie.tmdbId)
    : titleKey('series', entry.series.tmdbId)
}

// TMDB's first page, or null when TMDB failed, was rate-limited or has no key.
async function searchTmdb(
  ctx: Pick<ModuleContext, 'tmdb' | 'config'>,
  query: string,
  kind: TmdbMediaKind | undefined,
): Promise<TmdbSearchResult[] | null> {
  try {
    return await resolveTmdb(ctx).search(query, kind)
  } catch (err) {
    if (err instanceof TmdbError) {
      return null
    }
    throw err
  }
}

// Library movies and series among TMDB's hits, evicted ones included, keyed by kind and TMDB ID.
async function libraryEntriesFor(
  ctx: Pick<ModuleContext, 'db'>,
  hits: TmdbSearchResult[],
  userId: string,
): Promise<Map<string, TitleListEntry>> {
  const tmdbIdsOf = (kind: TmdbMediaKind) =>
    hits.filter((hit) => hit.kind === kind).map((hit) => hit.tmdbId)
  const [movies, series] = await Promise.all([
    getMoviesByTmdbIds(ctx.db, tmdbIdsOf('movie'), userId),
    getSeriesByTmdbIds(ctx.db, tmdbIdsOf('series'), userId),
  ])
  const entries: TitleListEntry[] = [
    ...movies.map((movie) => ({ kind: 'movie' as const, movie })),
    ...series.map((s) => ({ kind: 'series' as const, series: s })),
  ]
  return new Map(entries.map((entry) => [entryKey(entry), entry]))
}

export const module: ApiModule = {
  name: 'cinema-search',
  rpc(router, ctx) {
    const artUrl = createArtUrlSigner(ctx)
    const imageUrl = createCatalogImageUrlSigner(ctx)

    router.rpc(
      CinemaService.method.searchTitles,
      async (req, call): Promise<SearchTitlesResponse> => {
        const { viewer } = await requireCinemaAccess(call, ctx)
        const kind = catalogKindFromWire(req.kind)
        const query = req.query.trim()
        if ([...query].length < SEARCH_MIN_QUERY_LENGTH) {
          return {}
        }

        const kinds = { movies: kind !== 'series', series: kind !== 'movie' }
        const [hits, people] = await Promise.all([
          searchTmdb(ctx, query, kind),
          getCreditedPeopleByName(ctx.db, query, kinds, SEARCH_PERSON_PROBE),
        ])
        const tmdbHits = hits ?? []
        // TMDB's hits can hold at most that many library titles, so reading that many more
        // than the cap, plus one, still leaves the cap and says whether more follow.
        const [inTmdb, library] = await Promise.all([
          libraryEntriesFor(ctx, tmdbHits, viewer.userId),
          getTitlesPage(ctx.db, {
            userId: viewer.userId,
            query,
            includeEvicted: true,
            sort: 'recent',
            limit: SEARCH_LIBRARY_EXTRAS + tmdbHits.length + 1,
            kinds,
          }),
        ])
        const extras = library
          .map(({ entry }) => entry)
          .filter((entry) => !inTmdb.has(entryKey(entry)))

        const items = [
          ...tmdbHits.map((hit) => {
            const entry = inTmdb.get(titleKey(hit.kind, hit.tmdbId))
            return entry
              ? libraryItem(entry, artUrl)
              : {
                  item: {
                    case: 'outsideTitle' as const,
                    value: catalogSearchResultToWire(hit, undefined, imageUrl),
                  },
                }
          }),
          ...extras
            .slice(0, SEARCH_LIBRARY_EXTRAS)
            .map((entry) => libraryItem(entry, artUrl)),
        ]
        return {
          items,
          outsideTitlesMissing: hits === null,
          person:
            people.length === 1 ? personToWire(people[0]!, artUrl) : undefined,
          moreLibraryTitles: extras.length > SEARCH_LIBRARY_EXTRAS,
        }
      },
    )
  },
}
