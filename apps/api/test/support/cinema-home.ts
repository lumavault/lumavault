import {
  ShelfKind,
  type ContinueWatchingItem,
  type GetHomeResponse,
  type Movie,
  type SeriesSummary,
  type ShelfItem,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

/** Items of the Home shelf of one kind, or none when Home left that shelf out. */
export function shelfItems(
  home: GetHomeResponse,
  kind: ShelfKind,
): ShelfItem[] {
  return home.shelves.find((shelf) => shelf.kind === kind)?.items ?? []
}

/** The Continue Watching shelf's entries. */
export function continueWatchingOf(
  home: GetHomeResponse,
): ContinueWatchingItem[] {
  return shelfItems(home, ShelfKind.CONTINUE_WATCHING).flatMap((entry) =>
    entry.item.case === 'continueWatching' ? [entry.item.value] : [],
  )
}

type CatalogEntry =
  { kind: 'movie'; value: Movie } | { kind: 'series'; value: SeriesSummary }

/** The Recently Added shelf's movies and series, in shelf order. */
export function recentlyAddedOf(home: GetHomeResponse): CatalogEntry[] {
  return shelfItems(home, ShelfKind.RECENTLY_ADDED).flatMap(
    (entry): CatalogEntry[] => {
      switch (entry.item.case) {
        case 'movie':
          return [{ kind: 'movie', value: entry.item.value }]
        case 'series':
          return [{ kind: 'series', value: entry.item.value }]
        default:
          return []
      }
    },
  )
}
