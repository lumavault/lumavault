import { CatalogKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

export type BrowseTab = 'movies' | 'series'

export interface BrowseSearch {
  tab: BrowseTab
  q?: string
}

export const BROWSE_PAGE_SIZE = 30

/** The title list kind each Browse tab asks for. */
export const BROWSE_KINDS: Record<BrowseTab, CatalogKind> = {
  movies: CatalogKind.MOVIE,
  series: CatalogKind.SERIES,
}

export function parseBrowseSearch(
  search: Record<string, unknown>,
): BrowseSearch {
  const q = typeof search.q === 'string' ? search.q.trim() : ''
  return {
    tab: search.tab === 'series' ? 'series' : 'movies',
    ...(q ? { q } : {}),
  }
}
