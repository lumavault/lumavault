import {
  CatalogKind,
  type CatalogSearchResult,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Link } from '@tanstack/react-router'
import {
  ART_HOVER_CLASS,
  CARD_LINK_CLASS,
  POSTER_WIDTH_CLASS,
} from '#/components/title/card-classes'
import { MediaRow } from '#/components/title/media-row'
import { MyListCardButton } from '#/components/title/my-list-button'
import { TitleArt } from '#/components/title/title-art'

function SimilarTitleLink({ result }: { result: CatalogSearchResult }) {
  const isMovie = result.kind === CatalogKind.MOVIE
  const art = (
    <TitleArt
      title={result.title}
      src={result.posterUrl}
      aspect="poster"
      className={ART_HOVER_CLASS}
    />
  )
  const className = `${CARD_LINK_CLASS} w-full`
  // A library title opens its library page; any other opens the page keyed by TMDB ID.
  if (result.inLibrary && result.libraryId) {
    return isMovie ? (
      <Link
        to="/movie/$movieId"
        params={{ movieId: result.libraryId }}
        aria-label={result.title}
        className={className}
      >
        {art}
      </Link>
    ) : (
      <Link
        to="/series/$seriesId"
        params={{ seriesId: result.libraryId }}
        aria-label={result.title}
        className={className}
      >
        {art}
      </Link>
    )
  }
  return (
    <Link
      to="/title/$kind/$tmdbId"
      params={{
        kind: isMovie ? 'movie' : 'series',
        tmdbId: String(result.tmdbId),
      }}
      aria-label={result.title}
      className={className}
    >
      {art}
    </Link>
  )
}

function SimilarTitleCard({ result }: { result: CatalogSearchResult }) {
  return (
    <div className={`relative ${POSTER_WIDTH_CLASS}`}>
      <SimilarTitleLink result={result} />
      <div className="absolute top-2 right-2">
        <MyListCardButton
          title={{ kind: result.kind, tmdbId: result.tmdbId }}
          name={result.title}
        />
      </div>
    </div>
  )
}

// Every stored similar title in stored order, hidden when there are none.
export function SimilarTitles({ titles }: { titles: CatalogSearchResult[] }) {
  if (titles.length === 0) {
    return null
  }
  return (
    <div className="pb-16">
      <MediaRow title="More like this">
        {titles.map((result) => (
          <SimilarTitleCard
            key={`${result.kind}:${result.tmdbId}`}
            result={result}
          />
        ))}
      </MediaRow>
    </div>
  )
}
