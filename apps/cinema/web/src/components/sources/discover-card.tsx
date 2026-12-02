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

function LibraryCard({
  result,
  kind,
}: {
  result: CatalogSearchResult
  kind: DiscoverKind
}) {
  const link =
    kind === 'movie'
      ? ({
          to: '/movie/$movieId',
          params: { movieId: result.libraryId },
        } as const)
      : ({
          to: '/series/$seriesId',
          params: { seriesId: result.libraryId },
        } as const)
  return (
    <Link {...link} aria-label={result.title} className={CARD_LINK_CLASS}>
      <CardBody result={result} badge="In library" />
    </Link>
  )
}

function OutsideCard({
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
  return (
    <Link
      to="/discover/$kind/$tmdbId"
      params={{ kind, tmdbId: String(result.tmdbId) }}
      search={{ q: query }}
      aria-label={dimmed ? `${result.title}, not available` : result.title}
      data-requestable={requestable}
      className={CARD_LINK_CLASS}
    >
      <CardBody result={result} dimmed={dimmed} />
    </Link>
  )
}

// Library titles open their usual page; the rest open the Discovery title page.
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
  if (result.inLibrary && result.libraryId) {
    return <LibraryCard result={result} kind={kind} />
  }
  return <OutsideCard result={result} kind={kind} query={query} />
}
