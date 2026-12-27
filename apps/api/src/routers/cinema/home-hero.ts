// Home's hero carousel, mixed from the shelves already built.
import { HOME_HERO_LIMIT } from './constants.js'
import {
  entryKey,
  type CatalogEntry,
  type SimilarEntry,
} from './home-convert.js'

/**
 * One title each from Recently Added, My List, the first Because you watched shelf and the
 * first genre shelf, then filled from Recently Added. Each source gives its first unpicked
 * title with a backdrop, otherwise its first unpicked title. Outside titles are never picked.
 */
export function buildHeroes(sources: {
  recentlyAdded: CatalogEntry[]
  myList: CatalogEntry[]
  becauseYouWatched: SimilarEntry[]
  genre: CatalogEntry[]
}): CatalogEntry[] {
  const picked = new Map<string, CatalogEntry>()
  const pickFrom = (entries: CatalogEntry[]) => {
    const unpicked = entries.filter((entry) => !picked.has(entryKey(entry)))
    const entry = unpicked.find(hasBackdrop) ?? unpicked[0]
    if (entry && picked.size < HOME_HERO_LIMIT) {
      picked.set(entryKey(entry), entry)
    }
  }
  pickFrom(sources.recentlyAdded)
  pickFrom(sources.myList)
  pickFrom(
    sources.becauseYouWatched.filter(
      (entry): entry is CatalogEntry => entry.kind !== 'outsideTitle',
    ),
  )
  pickFrom(sources.genre)
  while (picked.size < HOME_HERO_LIMIT) {
    const before = picked.size
    pickFrom(sources.recentlyAdded)
    if (picked.size === before) {
      break
    }
  }
  return [...picked.values()]
}

function hasBackdrop(entry: CatalogEntry): boolean {
  const title = entry.kind === 'movie' ? entry.movie : entry.series
  return title.backdropObjectId !== null
}
