export type BrowseTab = 'movies' | 'series'

export interface BrowseSearch {
  tab: BrowseTab
  q?: string
}

export const BROWSE_PAGE_SIZE = 30

export function parseBrowseSearch(
  search: Record<string, unknown>,
): BrowseSearch {
  const q = typeof search.q === 'string' ? search.q.trim() : ''
  return {
    tab: search.tab === 'series' ? 'series' : 'movies',
    ...(q ? { q } : {}),
  }
}
