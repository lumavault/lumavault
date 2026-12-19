// Home's hero carousel, picked from the shelves already built.
import { HOME_HERO_LIMIT } from './constants.js'
import type { CatalogEntry } from './home-convert.js'

export function buildHeroes(sources: {
  recentlyAdded: CatalogEntry[]
}): CatalogEntry[] {
  return sources.recentlyAdded.slice(0, HOME_HERO_LIMIT)
}
