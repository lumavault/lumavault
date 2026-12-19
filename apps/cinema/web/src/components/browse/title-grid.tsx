import type * as React from 'react'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { Spinner } from '@lumavault/ui/components/ui/spinner'
import { useInfiniteQuery } from '@lumavault/ui/rpc'
import { Link } from '@tanstack/react-router'
import { useLoadMore } from '#/components/browse/use-load-more'
import { MovieCard, SeriesCard } from '#/components/title/poster-cards'
import { BROWSE_KINDS, BROWSE_PAGE_SIZE, type BrowseTab } from '#/lib/browse'
import { FilmIcon, SearchXIcon } from 'lucide-react'

const GRID_CLASS =
  'grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-x-3 gap-y-6 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] sm:gap-x-4'

/** Cards in a grid fill their column. */
export const GRID_CARD_WIDTH = 'w-full'

const NOUNS: Record<BrowseTab, string> = { movies: 'movies', series: 'series' }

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

function GridSkeleton() {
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

function BrowseEmpty({ noun, query }: { noun: string; query: string }) {
  return query ? (
    <EmptyState
      className="border-0"
      icon={<SearchXIcon />}
      title={`No ${noun} match “${query}”`}
      description="Check the spelling, or try the other tab."
    >
      <Button
        variant="secondary"
        render={<Link to="/discover" search={{ q: query }} />}
      >
        Search all titles
      </Button>
    </EmptyState>
  ) : (
    <EmptyState
      className="border-0"
      icon={<FilmIcon />}
      title={`No ${noun} yet`}
      description="They show up here once they're added to the library."
    />
  )
}

// The Movies or Series grid, newest additions first.
export function BrowseGrid({ tab, query }: { tab: BrowseTab; query: string }) {
  const result = useInfiniteQuery(
    CinemaService.method.listTitles,
    {
      query,
      kind: BROWSE_KINDS[tab],
      pageSize: BROWSE_PAGE_SIZE,
      pageToken: '',
    },
    {
      pageParamKey: 'pageToken',
      getNextPageParam: (page) => page.nextPageToken || undefined,
    },
  )
  const items = result.data?.pages.flatMap((page) => page.items) ?? []
  const noun = NOUNS[tab]

  return (
    <PagedGrid
      noun={noun}
      state={result}
      count={items.length}
      empty={<BrowseEmpty noun={noun} query={query} />}
    >
      {items.map(({ item }) =>
        item.case === 'movie' ? (
          <li key={item.value.id}>
            <MovieCard movie={item.value} widthClassName={GRID_CARD_WIDTH} />
          </li>
        ) : item.case === 'series' ? (
          <li key={item.value.id}>
            <SeriesCard series={item.value} widthClassName={GRID_CARD_WIDTH} />
          </li>
        ) : null,
      )}
    </PagedGrid>
  )
}
