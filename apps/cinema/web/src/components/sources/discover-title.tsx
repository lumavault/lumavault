import type { CatalogSearchResult } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { Link, Navigate } from '@tanstack/react-router'
import {
  useCachedCatalogResult,
  type DiscoverKind,
} from '#/components/sources/discover'
import {
  useRequestable,
  type Requestable,
} from '#/components/sources/use-requestable'
import { SECONDARY_BUTTON_CLASS } from '#/components/title/title-buttons'
import { TitleHeader } from '#/components/title/title-header'
import { ArrowLeftIcon, PlusIcon, SearchIcon } from 'lucide-react'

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

// Details for a title that is not in the library yet. Requesting ships later, so the button stays off.
function DiscoverTitle({
  result,
  kind,
  query,
}: {
  result: CatalogSearchResult
  kind: DiscoverKind
  query: string
}) {
  const requestable = useRequestable(kind, result.tmdbId)

  return (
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
          <Button disabled className="h-11 gap-2 px-5 text-sm font-semibold">
            <PlusIcon className="size-4" />
            Request
          </Button>
          <Link
            to="/discover"
            search={query ? { q: query } : {}}
            className={SECONDARY_BUTTON_CLASS}
          >
            <ArrowLeftIcon className="size-4" />
            Back to results
          </Link>
          <div className="basis-full">
            <RequestStatus requestable={requestable} />
          </div>
        </>
      }
    />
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
