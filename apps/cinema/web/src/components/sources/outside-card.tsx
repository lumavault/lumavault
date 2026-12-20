import {
  CatalogKind,
  type CatalogSearchResult,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { cn } from '@lumavault/ui/lib/utils'
import { Link } from '@tanstack/react-router'
import { useRequestable } from '#/components/sources/use-requestable'
import {
  ART_HOVER_CLASS,
  CARD_LINK_CLASS,
} from '#/components/title/card-classes'
import { MyListCardButton } from '#/components/title/my-list-button'
import { NOT_AVAILABLE_ART_CLASS } from '#/components/title/not-available'
import { TitleArt } from '#/components/title/title-art'

// Shown when the server could not read a title's details, so the viewer can still open or remove it.
const UNKNOWN_TITLE = 'Unknown title'

// A TMDB title, opening its title page: poster, title and year. The My List button sits over the art,
// outside the link so it can be a button. With checkRequestable, a movie that cannot be requested is dimmed.
export function OutsideCard({
  result,
  widthClassName,
  badge,
  checkRequestable = false,
  discoverQuery,
}: {
  result: CatalogSearchResult
  widthClassName: string
  badge?: string
  checkRequestable?: boolean
  // Set on the Discover page, whose own title page keeps the request buttons until the title page has them.
  discoverQuery?: string
}) {
  const kind = result.kind === CatalogKind.SERIES ? 'series' : 'movie'
  const requestable = useRequestable(kind, result.tmdbId, checkRequestable)
  const dimmed = requestable === 'no'
  const name = result.title || UNKNOWN_TITLE
  return (
    <div className={`relative ${widthClassName}`}>
      <Link
        {...(discoverQuery === undefined
          ? { to: '/title/$kind/$tmdbId' as const }
          : {
              to: '/discover/$kind/$tmdbId' as const,
              search: { q: discoverQuery },
            })}
        params={{ kind, tmdbId: String(result.tmdbId) }}
        aria-label={dimmed ? `${name}, not available` : name}
        data-requestable={checkRequestable ? requestable : undefined}
        className={`${CARD_LINK_CLASS} w-full`}
      >
        <TitleArt
          title={name}
          src={result.posterUrl}
          aspect="poster"
          className={dimmed ? NOT_AVAILABLE_ART_CLASS : ART_HOVER_CLASS}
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
            {name}
          </span>
          {result.releaseYear ? (
            <span className="text-xs text-muted-foreground">
              {result.releaseYear}
            </span>
          ) : null}
        </div>
      </Link>
      <div className="absolute top-2 right-2">
        <MyListCardButton
          title={{ kind: result.kind, tmdbId: result.tmdbId }}
          name={name}
        />
      </div>
    </div>
  )
}
