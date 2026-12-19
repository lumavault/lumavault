import type {
  GetHomeResponse,
  ShelfItem,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { ShelfCard } from '#/components/home/home-cards'
import { MediaRow } from '#/components/title/media-row'

function shelfItemKey(entry: ShelfItem, index: number): string {
  switch (entry.item.case) {
    case 'movie':
    case 'series':
      return `${entry.item.case}:${entry.item.value.id}`
    case 'continueWatching': {
      const value = entry.item.value.item
      return value.case === 'movie'
        ? `cw:movie:${value.value.id}`
        : `cw:episode:${value.value?.episode?.id ?? index}`
    }
    default:
      return String(index)
  }
}

// Outside titles have no card yet, so a shelf of only those is left out.
function hasCard(entry: ShelfItem): boolean {
  return entry.item.case !== undefined && entry.item.case !== 'outsideTitle'
}

// The shelves under the hero, in the order the server sent them. Every shelf renders the same way.
export function HomeRows({ home }: { home: GetHomeResponse }) {
  return (
    <div className="flex flex-col gap-8 pb-16 sm:gap-10">
      {home.shelves.map((shelf, shelfIndex) =>
        shelf.items.some(hasCard) ? (
          <MediaRow key={`${shelf.kind}:${shelfIndex}`} title={shelf.title}>
            {shelf.items.map((entry, index) => (
              <ShelfCard key={shelfItemKey(entry, index)} entry={entry} />
            ))}
          </MediaRow>
        ) : null,
      )}
    </div>
  )
}
