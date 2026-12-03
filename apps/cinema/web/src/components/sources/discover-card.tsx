import type { CatalogSearchResult } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { cn } from '@lumavault/ui/lib/utils'
import { Link } from '@tanstack/react-router'
import { discoverKind, type DiscoverKind } from '#/components/sources/discover'
import { useRequestable } from '#/components/sources/use-requestable'
import { TitleArt } from '#/components/title/title-art'

const CARD_LINK_CLASS =
  'group/card block w-full rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'

const ART_HOVER_CLASS =
  'transition-[filter] duration-200 group-hover/card:brightness-115 motion-reduce:transition-none'

function CardBody({
  result,
  badge,
  dimmed = false,
}: {
  result: CatalogSearchResult
  badge?: string
  dimmed?: boolean
}) {
  return (
    <>
      <TitleArt
        title={result.title}
        src={result.posterUrl}
        aspect="poster"
        className={cn(ART_HOVER_CLASS, dimmed && 'opacity-40 grayscale')}
      >
        {badge ? (
          <span className="absolute top-2 left-2 rounded-sm bg-scrim/80 px-1.5 py-0.5 text-xs font-semibold">
            {badge}
          </span>
        ) : null}
      </TitleArt>
      <div className="mt-2 flex flex-col px-0.5">
        <span
          className={cn(
            'truncate text-sm font-semibold',
            dimmed && 'text-muted-foreground',
          )}
        >
          {result.title}
        </span>
        {result.releaseYear ? (
          <span className="text-xs text-muted-foreground">
            {result.releaseYear}
          </span>
        ) : null}
      </div>
    </>
  )
}

function LibraryMovieCard({ result }: { result: CatalogSearchResult }) {
  return (
    <Link
      to="/movie/$movieId"
      params={{ movieId: result.libraryId }}
      aria-label={result.title}
      className={CARD_LINK_CLASS}
    >
      <CardBody result={result} badge="In library" />
    </Link>
  )
}

function DiscoverTitleCard({
  result,
  kind,
  query,
}: {
  result: CatalogSearchResult
  kind: DiscoverKind
  query: string
}) {
  const requestable = useRequestable(kind, result.tmdbId)
  const dimmed = requestable === 'no'
  const inLibrary = result.inLibrary && result.libraryId !== ''
  return (
    <Link
      to="/discover/$kind/$tmdbId"
      params={{ kind, tmdbId: String(result.tmdbId) }}
      search={{ q: query }}
      aria-label={dimmed ? `${result.title}, not available` : result.title}
      data-requestable={requestable}
      className={CARD_LINK_CLASS}
    >
      <CardBody
        result={result}
        badge={inLibrary ? 'In library' : undefined}
        dimmed={dimmed}
      />
    </Link>
  )
}

// Library movies open their usual page. Everything else, library series included, opens the
// Discovery title page, so a series' missing episodes stay requestable.
export function DiscoverCard({
  result,
  query,
}: {
  result: CatalogSearchResult
  query: string
}) {
  const kind = discoverKind(result.kind)
  if (!kind) {
    return null
  }
  if (kind === 'movie' && result.inLibrary && result.libraryId) {
    return <LibraryMovieCard result={result} />
  }
  return <DiscoverTitleCard result={result} kind={kind} query={query} />
}
