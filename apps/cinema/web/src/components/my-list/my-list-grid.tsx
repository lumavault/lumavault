import {
  CatalogKind,
  CinemaService,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { useInfiniteQuery } from '@lumavault/ui/rpc'
import { Link } from '@tanstack/react-router'
import { GRID_CARD_WIDTH, PagedGrid } from '#/components/browse/title-grid'
import { OutsideCard } from '#/components/my-list/outside-card'
import { MyListCardButton } from '#/components/title/my-list-button'
import { MovieCard, SeriesCard } from '#/components/title/poster-cards'
import { BROWSE_PAGE_SIZE } from '#/lib/browse'
import { BookmarkIcon } from 'lucide-react'

function MyListEmpty() {
  return (
    <EmptyState
      className="border-0"
      icon={<BookmarkIcon />}
      title="Nothing saved yet"
      description="Save movies and series to find them here later."
    >
      <Button variant="secondary" render={<Link to="/browse" />}>
        Browse titles
      </Button>
    </EmptyState>
  )
}

// The viewer's saved titles, newest save first. Saving or removing a title refetches this list.
export function MyListGrid() {
  const result = useInfiniteQuery(
    CinemaService.method.listMyList,
    { pageSize: BROWSE_PAGE_SIZE, pageToken: '' },
    {
      pageParamKey: 'pageToken',
      getNextPageParam: (page) => page.nextPageToken || undefined,
    },
  )
  const items = result.data?.pages.flatMap((page) => page.items) ?? []

  return (
    <PagedGrid
      noun="saved titles"
      state={result}
      count={items.length}
      empty={<MyListEmpty />}
    >
      {items.map(({ item }) =>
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
          </li>
        ) : item.case === 'outsideTitle' ? (
          <li key={`outside-${item.value.kind}-${item.value.tmdbId}`}>
            <OutsideCard result={item.value} widthClassName={GRID_CARD_WIDTH} />
          </li>
        ) : null,
      )}
    </PagedGrid>
  )
}
