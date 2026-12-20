import {
  CatalogKind,
  type CatalogSearchResult,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Link } from '@tanstack/react-router'
import {
  ART_HOVER_CLASS,
  CARD_LINK_CLASS,
} from '#/components/title/card-classes'
import { MyListCardButton } from '#/components/title/my-list-button'
import { TitleArt } from '#/components/title/title-art'

// Shown when the server could not read a saved title's details, so the viewer can still open or remove it.
const UNKNOWN_TITLE = 'Unknown title'

// A saved title outside the library: poster, title and year, opening its outside title page. The My List
// button sits over the art, outside the link so it can be a button.
export function OutsideCard({
  result,
  widthClassName,
}: {
  result: CatalogSearchResult
  widthClassName: string
}) {
  const kind = result.kind === CatalogKind.SERIES ? 'series' : 'movie'
  const name = result.title || UNKNOWN_TITLE
  return (
    <div className={`relative ${widthClassName}`}>
      <Link
        to="/title/$kind/$tmdbId"
        params={{ kind, tmdbId: String(result.tmdbId) }}
        aria-label={name}
        className={`${CARD_LINK_CLASS} w-full`}
      >
        <TitleArt
          title={name}
          src={result.posterUrl}
          aspect="poster"
          className={ART_HOVER_CLASS}
        />
        <div className="mt-2 flex flex-col px-0.5">
          <span className="truncate text-sm font-semibold">{name}</span>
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
