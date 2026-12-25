import type * as React from 'react'
import {
  CatalogKind,
  type CatalogSeasonSummary,
  type OutsideTitle,
  type TitleState,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  seasonNumbersOf,
  SeriesRequestAction,
  SeriesSeasons,
} from '#/components/series/series-seasons'
import { TitleAudioLine } from '#/components/sources/title-audio-line'
import {
  CastAndCrew,
  type TitleCredits,
} from '#/components/title/cast-and-crew'
import { SimilarTitles } from '#/components/title/similar-titles'
import { MovieActions } from '#/components/title/title-actions'
import { TitleHeader } from '#/components/title/title-header'
import { TrailerButton } from '#/components/title/trailer-button'

// The page for a title outside the library; a series lists its seasons from TMDB. The viewer's own movie request turning Ready reloads
// the title call, which then answers with the library title and moves the page to its address.
export function OutsideTitleDetails({
  kind,
  tmdbId,
  state,
  title,
  summaries,
  details,
  extraAction,
}: {
  kind: CatalogKind
  tmdbId: number
  state: TitleState
  title: OutsideTitle
  // Every season TMDB lists for a series, empty for a movie.
  summaries: CatalogSeasonSummary[]
  details: TitleCredits
  extraAction?: React.ReactNode
}) {
  const firstSeason = seasonNumbersOf([], summaries)[0]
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
              <SeriesRequestAction
                tmdbSeriesId={tmdbId}
                stored={[]}
                seasonNumber={firstSeason}
                titleState={state}
              />
            )}
            <TrailerButton trailers={details.trailers} />
            {extraAction}
          </>
        }
        audio={
          <TitleAudioLine
            kind={kind === CatalogKind.MOVIE ? 'movie' : 'series'}
            tmdbId={tmdbId}
          />
        }
      />
      {kind === CatalogKind.SERIES && firstSeason !== undefined ? (
        // A new key resets the chosen season when moving between series.
        <SeriesSeasons
          key={tmdbId}
          tmdbSeriesId={tmdbId}
          stored={[]}
          summaries={summaries}
          defaultSeason={firstSeason}
        />
      ) : null}
      <CastAndCrew cast={details.cast} crew={details.crew} />
      <SimilarTitles titles={details.similarTitles} />
    </>
  )
}
