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
import { BROWSE_PAGE_SIZE, type BrowseTab } from '#/lib/browse'
import { FilmIcon, SearchXIcon } from 'lucide-react'

const GRID_CLASS =
  'grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-x-3 gap-y-6 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] sm:gap-x-4'

const NOUNS: Record<BrowseTab, string> = { movies: 'movies', series: 'series' }

interface GridState {
  isPending: boolean
  isError: boolean
  hasNextPage: boolean
  isFetchingNextPage: boolean
  isFetchNextPageError: boolean
  fetchNextPage: () => unknown
  refetch: () => unknown
}

interface TitleGridProps {
  tab: BrowseTab
  query: string
  state: GridState
  count: number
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

// Shared layout and paging for the Movies and Series grids.
function TitleGrid({ tab, query, state, count, children }: TitleGridProps) {
  const canLoadMore =
    state.hasNextPage &&
    !state.isFetchingNextPage &&
    !state.isFetchNextPageError
  const sentinelRef = useLoadMore(canLoadMore, () => void state.fetchNextPage())

  if (state.isPending) {
    return <GridSkeleton />
  }
  if (state.isError) {
    return (
      <div className="flex flex-col items-start gap-3 py-12">
        <p>Couldn't load {NOUNS[tab]}.</p>
        <Button variant="secondary" onClick={() => void state.refetch()}>
          Try again
        </Button>
      </div>
    )
  }
  if (count === 0) {
    return query ? (
      <EmptyState
        className="border-0"
        icon={<SearchXIcon />}
        title={`No ${NOUNS[tab]} match “${query}”`}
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
        title={`No ${NOUNS[tab]} yet`}
        description="They show up here once they're added to the library."
      />
    )
  }

  return (
    <>
      <ul className={GRID_CLASS}>{children}</ul>
      <div ref={sentinelRef} className="flex justify-center py-8">
        {state.isFetchingNextPage ? (
          <Spinner aria-label={`Loading more ${NOUNS[tab]}`} />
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

const CARD_WIDTH = 'w-full'

export function MoviesGrid({ query }: { query: string }) {
  const result = useInfiniteQuery(
    CinemaService.method.listMovies,
    { query, pageSize: BROWSE_PAGE_SIZE, pageToken: '' },
    {
      pageParamKey: 'pageToken',
      getNextPageParam: (page) => page.nextPageToken || undefined,
    },
  )
  const movies = result.data?.pages.flatMap((page) => page.movies) ?? []

  return (
    <TitleGrid tab="movies" query={query} state={result} count={movies.length}>
      {movies.map((movie) => (
        <li key={movie.id}>
          <MovieCard movie={movie} widthClassName={CARD_WIDTH} />
        </li>
      ))}
    </TitleGrid>
  )
}

export function SeriesGrid({ query }: { query: string }) {
  const result = useInfiniteQuery(
    CinemaService.method.listSeries,
    { query, pageSize: BROWSE_PAGE_SIZE, pageToken: '' },
    {
      pageParamKey: 'pageToken',
      getNextPageParam: (page) => page.nextPageToken || undefined,
    },
  )
  const series = result.data?.pages.flatMap((page) => page.series) ?? []

  return (
    <TitleGrid tab="series" query={query} state={result} count={series.length}>
      {series.map((item) => (
        <li key={item.id}>
          <SeriesCard series={item} widthClassName={CARD_WIDTH} />
        </li>
      ))}
    </TitleGrid>
  )
}
