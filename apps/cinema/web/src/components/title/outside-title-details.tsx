import type * as React from 'react'
import {
  CatalogKind,
  type OutsideTitle,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  movieTarget,
  useRefreshWhenReady,
  useRequestStatuses,
} from '#/components/sources/use-request-status'
import {
  CastAndCrew,
  type TitleCredits,
} from '#/components/title/cast-and-crew'
import { SimilarTitles } from '#/components/title/similar-titles'
import { TitleHeader } from '#/components/title/title-header'
import { TrailerButton } from '#/components/title/trailer-button'

// The page for a title outside the library. The viewer's own movie request turning Ready reloads
// the title call, which then answers with the library title and moves the page to its address.
export function OutsideTitleDetails({
  kind,
  tmdbId,
  title,
  details,
  extraAction,
}: {
  kind: CatalogKind
  tmdbId: number
  title: OutsideTitle
  details: TitleCredits
  extraAction?: React.ReactNode
}) {
  const statuses = useRequestStatuses(
    kind === CatalogKind.MOVIE ? [movieTarget(tmdbId)] : [],
  )
  useRefreshWhenReady(statuses.anyReady)

  return (
    <>
      <TitleHeader
        title={title.title}
        overview={title.overview}
        meta={title.releaseYear ? [String(title.releaseYear)] : []}
        ageRating={title.ageRating}
        score={title.score}
        genres={details.genres.map((genre) => genre.name)}
        posterUrl={title.posterUrl}
        backdropUrl={title.backdropUrl}
        actions={
          <>
            <TrailerButton trailers={details.trailers} />
            {extraAction}
          </>
        }
      />
      <CastAndCrew cast={details.cast} crew={details.crew} />
      <SimilarTitles titles={details.similarTitles} />
    </>
  )
}
