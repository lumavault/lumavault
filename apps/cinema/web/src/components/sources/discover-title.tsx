import * as React from 'react'
import type { CatalogSearchResult } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { Link, Navigate } from '@tanstack/react-router'
import { CatalogSeasons } from '#/components/sources/catalog-seasons'
import {
  useCachedCatalogResult,
  type DiscoverKind,
} from '#/components/sources/discover'
import { MovieRequest } from '#/components/sources/movie-request'
import {
  PLAY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
} from '#/components/title/title-buttons'
import { TitleHeader } from '#/components/title/title-header'
import { ArrowLeftIcon, LibraryIcon, SearchIcon } from 'lucide-react'

// Details for a title that is not in the library yet. A series lists its episodes to request.
function DiscoverTitle({
  result,
  kind,
  query,
}: {
  result: CatalogSearchResult
  kind: DiscoverKind
  query: string
}) {
  return (
    <>
      <TitleHeader
        title={result.title}
        overview={result.overview}
        meta={[
          result.releaseYear ? String(result.releaseYear) : '',
          kind === 'movie' ? 'Movie' : 'Series',
        ].filter(Boolean)}
        posterUrl={result.posterUrl}
        backdropUrl={result.backdropUrl}
        actions={
          <>
            {kind === 'movie' ? <MovieRequest tmdbId={result.tmdbId} /> : null}
            {kind === 'series' && result.inLibrary && result.libraryId ? (
              <Link
                to="/series/$seriesId"
                params={{ seriesId: result.libraryId }}
                className={PLAY_BUTTON_CLASS}
              >
                <LibraryIcon className="size-4" />
                Open in library
              </Link>
            ) : null}
            <Link
              to="/discover"
              search={query ? { q: query } : {}}
              className={SECONDARY_BUTTON_CLASS}
            >
              <ArrowLeftIcon className="size-4" />
              Back to results
            </Link>
          </>
        }
      />
      {kind === 'series' ? (
        <CatalogSeasons tmdbSeriesId={result.tmdbId} />
      ) : null}
    </>
  )
}

// Library titles redirect to their usual page; a title missing from cached searches asks for a new search.
export function CachedDiscoverTitle({
  kind,
  tmdbId,
  query,
}: {
  kind: DiscoverKind
  tmdbId: number
  query: string
}) {
  const result = useCachedCatalogResult(kind, tmdbId)
  // A series that reaches the library while open stays here, so its other episodes stay in view.
  const [openedInLibrary] = React.useState(() => Boolean(result?.inLibrary))

  if (!result) {
    return (
      <div className="flex min-h-svh items-center justify-center px-4">
        <EmptyState
          className="border-0"
          icon={<SearchIcon />}
          title="Search again to see this title"
          description="Find it on Discover to see its details."
        >
          <Button
            render={<Link to="/discover" search={query ? { q: query } : {}} />}
          >
            Go to Discover
          </Button>
        </EmptyState>
      </div>
    )
  }
  if (result.inLibrary && result.libraryId) {
    if (kind === 'series' && !openedInLibrary) {
      return <DiscoverTitle result={result} kind={kind} query={query} />
    }
    return kind === 'movie' ? (
      <Navigate
        to="/movie/$movieId"
        params={{ movieId: result.libraryId }}
        replace
      />
    ) : (
      <Navigate
        to="/series/$seriesId"
        params={{ seriesId: result.libraryId }}
        replace
      />
    )
  }
  return <DiscoverTitle result={result} kind={kind} query={query} />
}
