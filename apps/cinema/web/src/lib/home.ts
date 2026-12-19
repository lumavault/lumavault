import type {
  ContinueWatchingItem,
  GetHomeResponse,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

export function isEmptyHome(home: GetHomeResponse): boolean {
  return (
    home.heroes.length === 0 &&
    home.shelves.every((shelf) => shelf.items.length === 0)
  )
}

// Every in-progress entry on any shelf, so a featured series can resume where the viewer left off.
export function continueWatchingEntries(
  home: GetHomeResponse,
): ContinueWatchingItem[] {
  return home.shelves.flatMap((shelf) =>
    shelf.items.flatMap((entry) =>
      entry.item.case === 'continueWatching' ? [entry.item.value] : [],
    ),
  )
}
