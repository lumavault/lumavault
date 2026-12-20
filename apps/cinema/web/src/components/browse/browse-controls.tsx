import type { Genre } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lumavault/ui/components/ui/select'
import { useNavigate } from '@tanstack/react-router'
import { TypeSwitch } from '#/components/browse/type-switch'
import {
  BROWSE_SORT_LABELS,
  DEFAULT_BROWSE_SORT,
  type BrowseSearch,
  type BrowseSort,
} from '#/lib/browse'

const ALL_GENRES = 'all'

const SORTS = Object.keys(BROWSE_SORT_LABELS) as BrowseSort[]

const TRIGGER_CLASS = 'h-10 text-sm'

interface BrowseControlsProps {
  search: BrowseSearch
  // Empty until the genre list loads or when it fails to load.
  genres: Genre[]
}

// Type, genre and sort pickers. Each choice goes into the URL and keeps the others, including the text query.
export function BrowseControls({ search, genres }: BrowseControlsProps) {
  const navigate = useNavigate({ from: '/browse' })
  const sort = search.sort ?? DEFAULT_BROWSE_SORT
  const genreItems = [
    { value: ALL_GENRES, label: 'All genres' },
    ...genres.map((genre) => ({ value: genre.id, label: genre.name })),
  ]
  // Until the genre list loads, the picked genre has no name yet; show a generic label rather than its ID.
  if (search.genre && !genres.some((genre) => genre.id === search.genre)) {
    genreItems.push({ value: search.genre, label: 'Genre' })
  }
  const sortItems = SORTS.map((value) => ({
    value,
    label: BROWSE_SORT_LABELS[value],
  }))

  return (
    <div className="flex flex-wrap items-center gap-3">
      <TypeSwitch to="/browse" type={search.type} />
      <Select
        items={genreItems}
        value={search.genre ?? ALL_GENRES}
        onValueChange={(value) =>
          void navigate({
            search: (prev) => ({
              ...prev,
              genre: value === ALL_GENRES ? undefined : (value ?? undefined),
            }),
          })
        }
      >
        <SelectTrigger aria-label="Genre" className={`${TRIGGER_CLASS} w-44`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {genreItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      <Select
        items={sortItems}
        value={sort}
        onValueChange={(value) =>
          void navigate({
            search: (prev) => ({
              ...prev,
              sort:
                value === DEFAULT_BROWSE_SORT
                  ? undefined
                  : (value as BrowseSort),
            }),
          })
        }
      >
        <SelectTrigger aria-label="Sort by" className={`${TRIGGER_CLASS} w-44`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {sortItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  )
}
