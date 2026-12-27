import type { SearchItem } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { CatalogKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { GRID_CARD_WIDTH, GRID_CLASS } from '#/components/browse/title-grid'
import { OutsideCard } from '#/components/sources/outside-card'
import { MyListCardButton } from '#/components/title/my-list-button'
import { MovieCard, SeriesCard } from '#/components/title/poster-cards'

const OUTSIDE_BADGE = 'Not in library'

// Library and outside titles in one grid. Library cards open their library page, outside cards
// their title page, dimmed when the movie cannot be requested.
export function SearchGrid({ items }: { items: SearchItem[] }) {
  return (
    <ul className={GRID_CLASS}>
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
            <OutsideCard
              result={item.value}
              widthClassName={GRID_CARD_WIDTH}
              badge={OUTSIDE_BADGE}
              checkRequestable
            />
          </li>
        ) : null,
      )}
    </ul>
  )
}
