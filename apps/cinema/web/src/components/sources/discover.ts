import {
  CatalogKind,
  CinemaService,
  type CatalogSearchResult,
  type SearchCatalogResponse,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { createConnectQueryKey, useQueryClient } from '@lumavault/ui/rpc'

export type DiscoverKind = 'movie' | 'series'

export interface DiscoverSearch {
  q?: string
}

export function parseDiscoverSearch(
  search: Record<string, unknown>,
): DiscoverSearch {
  // The router parses a query such as 1984 as a number.
  const raw = typeof search.q === 'number' ? String(search.q) : search.q
  const q = typeof raw === 'string' ? raw.trim() : ''
  return q ? { q } : {}
}

export function parseDiscoverKind(kind: string): DiscoverKind | null {
  return kind === 'movie' || kind === 'series' ? kind : null
}

export function discoverKind(kind: CatalogKind): DiscoverKind | null {
  switch (kind) {
    case CatalogKind.MOVIE:
      return 'movie'
    case CatalogKind.SERIES:
      return 'series'
    default:
      return null
  }
}

// There is no viewer RPC that loads one catalog title, so the title page reads it back from
// the searches already cached. A cold load finds nothing and the page asks for a new search.
export function useCachedCatalogResult(
  kind: DiscoverKind,
  tmdbId: number,
): CatalogSearchResult | undefined {
  const queryClient = useQueryClient()
  const cached = queryClient.getQueriesData<SearchCatalogResponse>({
    queryKey: createConnectQueryKey({
      schema: CinemaService.method.searchCatalog,
      cardinality: 'finite',
    }),
  })
  for (const [, response] of cached) {
    const match = response?.results.find(
      (result) =>
        result.tmdbId === tmdbId && discoverKind(result.kind) === kind,
    )
    if (match) {
      return match
    }
  }
  return undefined
}
