import type * as React from 'react'
import {
  CatalogKind,
  type OutsideTitle,
  type TitleState,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CastAndCrew,
  type TitleCredits,
} from '#/components/title/cast-and-crew'
import { SimilarTitles } from '#/components/title/similar-titles'
import {
  MovieActions,
  OutsideSeriesActions,
} from '#/components/title/title-actions'
import { TitleHeader } from '#/components/title/title-header'
import { TrailerButton } from '#/components/title/trailer-button'

// The page for a title outside the library. The viewer's own movie request turning Ready reloads
// the title call, which then answers with the library title and moves the page to its address.
export function OutsideTitleDetails({
  kind,
  tmdbId,
  state,
  title,
  details,
  extraAction,
}: {
  kind: CatalogKind
  tmdbId: number
  state: TitleState
  title: OutsideTitle
  details: TitleCredits
  extraAction?: React.ReactNode
}) {
  return (
    <>
      <TitleHeader
        title={title.title}
        overview={title.overview}
        meta={title.releaseYear ? [String(title.releaseYear)] : []}
        ageRating={title.ageRating}
        score={title.score}
        genres={details.genres}
        posterUrl={title.posterUrl}
        backdropUrl={title.backdropUrl}
        actions={
          <>
            {kind === CatalogKind.MOVIE ? (
              <MovieActions tmdbId={tmdbId} state={state} />
            ) : (
              <OutsideSeriesActions state={state} />
            )}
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
