import { CatalogKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { BROWSE_KINDS, type BrowseType } from '#/lib/browse'

// A shorter query shows the empty Search page and makes no call.
export const SEARCH_MIN_LENGTH = 2

// The type is left out of the URL when it holds its default: all types.
export interface SearchPageSearch {
  q?: string
  type?: BrowseType
}

// Counts characters as the server does, so one emoji is one character.
export function isSearchable(q: string | undefined): q is string {
  return [...(q ?? '')].length >= SEARCH_MIN_LENGTH
}

export function searchKind(type: BrowseType | undefined): CatalogKind {
  return type ? BROWSE_KINDS[type] : CatalogKind.UNSPECIFIED
}

export function parseSearchPageSearch(
  search: Record<string, unknown>,
): SearchPageSearch {
  // The router parses a query such as 1984 as a number.
  const raw = typeof search.q === 'number' ? String(search.q) : search.q
  const q = typeof raw === 'string' ? raw.trim() : ''
  const type =
    search.type === 'movies' || search.type === 'series'
      ? search.type
      : undefined
  return {
    ...(q ? { q } : {}),
    ...(type ? { type } : {}),
  }
}
