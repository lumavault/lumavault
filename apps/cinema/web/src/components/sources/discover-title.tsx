import * as React from 'react'
import type { CatalogSearchResult } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { RequestStatus as Status } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { Link, Navigate, useNavigate } from '@tanstack/react-router'
import { CatalogSeasons } from '#/components/sources/catalog-seasons'
import {
  useCachedCatalogResult,
  type DiscoverKind,
} from '#/components/sources/discover'
import { RequestControl } from '#/components/sources/request-control'
import {
  movieTarget,
  useRefreshWhenReady,
  useRequestStatuses,
  useRequestTitle,
} from '#/components/sources/use-request-status'
import {
  useRequestable,
  type Requestable,
} from '#/components/sources/use-requestable'
import {
  PLAY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
} from '#/components/title/title-buttons'
import { TitleHeader } from '#/components/title/title-header'
import { ArrowLeftIcon, LibraryIcon, SearchIcon } from 'lucide-react'

const STATUS_TEXT: Record<Requestable, string> = {
  checking: 'Checking if this can be requested…',
  yes: 'Can be requested',
  no: 'Not available to request right now',
  unknown: "Can't be requested yet",
}

function RequestStatus({ requestable }: { requestable: Requestable }) {
  return (
    <p
      role="status"
      data-requestable={requestable}
      className={
        requestable === 'yes'
          ? 'text-sm font-medium text-foreground'
          : 'text-sm font-medium text-muted-foreground'
      }
    >
      {STATUS_TEXT[requestable]}
    </p>
  )
}

// Play now and When ready buttons and status for a movie. Ready opens its library page once the search reloads.
function MovieRequest({ tmdbId }: { tmdbId: number }) {
  const requestable = useRequestable('movie', tmdbId)
  const target = movieTarget(tmdbId)
  const statuses = useRequestStatuses([target])
  const status = statuses.statusOf(target)
  const { request, playNow, isPending } = useRequestTitle()
  const navigate = useNavigate()
  useRefreshWhenReady(statuses.anyReady)

  return (
    <>
      <RequestControl
        status={status}
        disabled={isPending || requestable !== 'yes'}
        onRequest={() => request({ case: 'tmdbMovieId', value: tmdbId })}
        onPlayNow={() =>
          playNow(
            { case: 'tmdbMovieId', value: tmdbId },
            () =>
              void navigate({
                to: '/discover/watch/movie/$tmdbId',
                params: { tmdbId: String(tmdbId) },
              }),
          )
        }
      />
      {status === Status.NOT_REQUESTED ? (
        <div className="order-last basis-full">
          <RequestStatus requestable={requestable} />
        </div>
      ) : null}
    </>
  )
}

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
