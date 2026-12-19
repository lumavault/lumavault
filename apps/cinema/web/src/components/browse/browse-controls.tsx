import type { Genre } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lumavault/ui/components/ui/select'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  BROWSE_SORT_LABELS,
  DEFAULT_BROWSE_SORT,
  type BrowseSearch,
  type BrowseSort,
  type BrowseType,
} from '#/lib/browse'

const ALL_GENRES = 'all'

const TYPES: { type: BrowseType | undefined; label: string }[] = [
  { type: undefined, label: 'All' },
  { type: 'movies', label: 'Movies' },
  { type: 'series', label: 'Series' },
]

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
      <nav aria-label="Type" className="flex gap-1 rounded-full bg-card p-1">
        {TYPES.map((item) => (
          <Link
            key={item.label}
            to="/browse"
            search={(prev) => ({ ...prev, type: item.type })}
            aria-current={item.type === search.type ? 'page' : undefined}
            className="rounded-full px-4 py-1.5 text-sm font-medium text-foreground/70 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-foreground aria-[current=page]:text-background motion-reduce:transition-none"
          >
            {item.label}
          </Link>
        ))}
      </nav>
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
