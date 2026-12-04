import * as React from 'react'
import type {
  ContinueWatchingItem,
  GetHomeResponse,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CatalogCard,
  ContinueCard,
  MovieCard,
  SeeAllCard,
  SeriesCard,
} from '#/components/home/home-cards'
import { MediaRow } from '#/components/home/media-row'

function continueKey(entry: ContinueWatchingItem): string | undefined {
  return entry.item.case === 'movie'
    ? entry.item.value.id
    : entry.item.value?.episode?.id
}

// The rows under the hero. Rows with nothing in them are left out.
export function HomeRows({ home }: { home: GetHomeResponse }) {
  const [expandedContinueId, setExpandedContinueId] = React.useState<
    string | null
  >(null)

  return (
    <div className="flex flex-col gap-8 pb-16 sm:gap-10">
      {home.continueWatching.length > 0 ? (
        <MediaRow title="Continue Watching">
          {home.continueWatching.map((entry) => {
            const id = continueKey(entry)
            return (
              <ContinueCard
                key={id}
                entry={entry}
                expanded={Boolean(id) && expandedContinueId === id}
                onToggle={() =>
                  setExpandedContinueId((current) =>
                    current === id ? null : (id ?? null),
                  )
                }
                onCollapse={() =>
                  setExpandedContinueId((current) =>
                    current === id ? null : current,
                  )
                }
              />
            )
          })}
        </MediaRow>
      ) : null}
      {home.recentlyAdded.length > 0 ? (
        <MediaRow title="Recently Added">
          {home.recentlyAdded.map((item) => (
            <CatalogCard key={item.item.value?.id} item={item} />
          ))}
        </MediaRow>
      ) : null}
      {home.movies.length > 0 ? (
        <MediaRow title="Movies">
          {home.movies.map((movie) => (
            <MovieCard key={movie.id} movie={movie} />
          ))}
          <SeeAllCard tab="movies" />
        </MediaRow>
      ) : null}
      {home.series.length > 0 ? (
        <MediaRow title="Series">
          {home.series.map((series) => (
            <SeriesCard key={series.id} series={series} />
          ))}
          <SeeAllCard tab="series" />
        </MediaRow>
      ) : null}
    </div>
  )
}
