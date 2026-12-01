export type BrowseTab = 'movies' | 'series'

export interface BrowseSearch {
  tab: BrowseTab
  q?: string
}

export const BROWSE_PAGE_SIZE = 30

// Wait for a pause in typing so each keystroke does not become a search request.
export const SEARCH_DEBOUNCE_MS = 300

export function parseBrowseSearch(
  search: Record<string, unknown>,
): BrowseSearch {
  const q = typeof search.q === 'string' ? search.q.trim() : ''
  return {
    tab: search.tab === 'series' ? 'series' : 'movies',
    ...(q ? { q } : {}),
  }
}
