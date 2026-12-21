import type * as React from 'react'
import {
  CatalogKind,
  CinemaService,
  type PersonCredit,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { Spinner } from '@lumavault/ui/components/ui/spinner'
import { useInfiniteQuery } from '@lumavault/ui/rpc'
import { useNavigate } from '@tanstack/react-router'
import { useLoadMore } from '#/components/browse/use-load-more'
import { MyListCardButton } from '#/components/title/my-list-button'
import { MovieCard, SeriesCard } from '#/components/title/poster-cards'
import {
  BROWSE_KINDS,
  BROWSE_PAGE_SIZE,
  BROWSE_SORTS,
  DEFAULT_BROWSE_SORT,
  personRoleLabel,
  type BrowseSearch,
} from '#/lib/browse'
import { FilmIcon, SearchXIcon } from 'lucide-react'

export const GRID_CLASS =
  'grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-x-3 gap-y-6 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] sm:gap-x-4'

/** Cards in a grid fill their column. */
export const GRID_CARD_WIDTH = 'w-full'

interface GridState {
  isPending: boolean
  isLoadingError: boolean
  hasNextPage: boolean
  isFetchingNextPage: boolean
  isFetchNextPageError: boolean
  fetchNextPage: () => unknown
  refetch: () => unknown
}

interface PagedGridProps {
  // Names what the grid holds in its error and loading text, such as movies.
  noun: string
  state: GridState
  count: number
  empty: React.ReactNode
  children: React.ReactNode
}

export function GridSkeleton() {
  return (
    <div className={GRID_CLASS} aria-hidden>
      {Array.from({ length: 12 }, (_, i) => (
        <Skeleton key={i} className="aspect-[2/3] rounded-md" />
      ))}
    </div>
  )
}

/** Layout, paging, loading and error states for a poster grid; the caller supplies its empty state. */
export function PagedGrid({
  noun,
  state,
  count,
  empty,
  children,
}: PagedGridProps) {
  const canLoadMore =
    state.hasNextPage &&
    !state.isFetchingNextPage &&
    !state.isFetchNextPageError
  const sentinelRef = useLoadMore(canLoadMore, () => void state.fetchNextPage())

  if (state.isPending) {
    return <GridSkeleton />
  }
  // A failed refetch or next page keeps the titles already shown; only a failed first load replaces them.
  if (state.isLoadingError) {
    return (
      <div className="flex flex-col items-start gap-3 py-12">
        <p>Couldn't load {noun}.</p>
        <Button variant="secondary" onClick={() => void state.refetch()}>
          Try again
        </Button>
      </div>
    )
  }
  if (count === 0) {
    return empty
  }

  return (
    <>
      <ul className={GRID_CLASS}>{children}</ul>
      <div ref={sentinelRef} className="flex justify-center py-8">
        {state.isFetchingNextPage ? (
          <Spinner aria-label={`Loading more ${noun}`} />
        ) : state.isFetchNextPageError ? (
          <Button
            variant="secondary"
            onClick={() => void state.fetchNextPage()}
          >
            Load more
          </Button>
        ) : null}
      </div>
    </>
  )
}

function BrowseEmpty({ search }: { search: BrowseSearch }) {
  const navigate = useNavigate({ from: '/browse' })

  // Sort alone never hides a title, so it does not make an empty page a filtered one.
  if (search.type || search.genre || search.person) {
    return (
      <EmptyState
        className="border-0"
        icon={<SearchXIcon />}
        title="No titles match these filters"
        description="Try a different type, genre or person."
      >
        <Button
          variant="secondary"
          onClick={() => void navigate({ search: {} })}
        >
          Clear filters
        </Button>
      </EmptyState>
    )
  }
  return (
    <EmptyState
      className="border-0"
      icon={<FilmIcon />}
      title="No titles yet"
      description="They show up here once they're added to the library."
    />
  )
}

// Held back while enabled is false, so a filter that is not yet known to be real never reaches the list call.
export function useBrowseTitles(search: BrowseSearch, enabled: boolean) {
  return useInfiniteQuery(
    CinemaService.method.listTitles,
    {
      ...(search.type ? { kind: BROWSE_KINDS[search.type] } : {}),
      genreId: search.genre ?? '',
      personId: search.person ?? '',
      sort: BROWSE_SORTS[search.sort ?? DEFAULT_BROWSE_SORT],
      pageSize: BROWSE_PAGE_SIZE,
      pageToken: '',
    },
    {
      pageParamKey: 'pageToken',
      getNextPageParam: (page) => page.nextPageToken || undefined,
      enabled,
    },
  )
}

// What the filtered person did on the title, under its card. The full text is in the tooltip
// when the line is cut short.
function RoleCaption({ credit }: { credit: PersonCredit | undefined }) {
  const label = personRoleLabel(credit)
  return label ? (
    <p className="mt-2 truncate text-xs text-muted-foreground" title={label}>
      {label}
    </p>
  ) : null
}

// Movies and series together, filtered and sorted by the Browse URL.
export function BrowseGrid({
  search,
  result,
}: {
  search: BrowseSearch
  result: ReturnType<typeof useBrowseTitles>
}) {
  const items = result.data?.pages.flatMap((page) => page.items) ?? []

  return (
    <PagedGrid
      noun="titles"
      state={result}
      count={items.length}
      empty={<BrowseEmpty search={search} />}
    >
      {items.map(({ item, personCredit }) =>
        item.case === 'movie' ? (
          <li key={`movie-${item.value.id}`}>
            <MovieCard
              movie={item.value}
              widthClassName={GRID_CARD_WIDTH}
              action={
                <MyListCardButton
                  title={{ kind: CatalogKind.MOVIE, tmdbId: item.value.tmdbId }}
                  name={item.value.title}
                />
              }
            />
            <RoleCaption credit={personCredit} />
          </li>
        ) : item.case === 'series' ? (
          <li key={`series-${item.value.id}`}>
            <SeriesCard
              series={item.value}
              widthClassName={GRID_CARD_WIDTH}
              action={
                <MyListCardButton
                  title={{
                    kind: CatalogKind.SERIES,
                    tmdbId: item.value.tmdbId,
                  }}
                  name={item.value.title}
                />
              }
            />
            <RoleCaption credit={personCredit} />
          </li>
        ) : null,
      )}
    </PagedGrid>
  )
}
