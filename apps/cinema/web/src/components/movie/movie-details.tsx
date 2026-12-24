import type * as React from 'react'
import type {
  Movie,
  TitleState,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { AutoQueuedNote } from '#/components/sources/auto-queued-note'
import { TitleAudioLine } from '#/components/sources/title-audio-line'
import {
  CastAndCrew,
  type TitleCredits,
} from '#/components/title/cast-and-crew'
import { ProgressBar } from '#/components/title/progress-bar'
import { SimilarTitles } from '#/components/title/similar-titles'
import { MovieActions } from '#/components/title/title-actions'
import { TitleHeader } from '#/components/title/title-header'
import { TrailerButton } from '#/components/title/trailer-button'
import { formatRuntime } from '#/lib/format'
import { canResume } from '#/lib/progress'

// extraAction renders at the end of the button row, for actions other features add.
export function MovieDetails({
  movie,
  state,
  details,
  extraAction,
}: {
  movie: Movie
  state: TitleState
  details: TitleCredits
  extraAction?: React.ReactNode
}) {
  const resume = canResume(movie.progress)

  return (
    <>
      <TitleHeader
        title={movie.title}
        overview={movie.overview}
        meta={[
          movie.releaseYear ? String(movie.releaseYear) : '',
          formatRuntime(movie.runtimeMinutes),
        ].filter(Boolean)}
        ageRating={movie.ageRating}
        score={movie.score}
        genres={details.genres}
        posterUrl={movie.posterUrl}
        backdropUrl={movie.backdropUrl}
        backdropFullUrl={movie.backdropFullUrl}
        actions={
          <>
            <MovieActions tmdbId={movie.tmdbId} state={state} movie={movie} />
            <TrailerButton trailers={details.trailers} />
            {extraAction}
            {/* A movie still on its way shows its note with the request actions instead. */}
            {movie.available && movie.autoQueued ? (
              <AutoQueuedNote className="basis-full" />
            ) : null}
            {resume ? (
              <ProgressBar
                progress={movie.progress}
                className="w-40 basis-full rounded-full sm:basis-auto"
              />
            ) : null}
          </>
        }
        audio={
          <TitleAudioLine
            kind="movie"
            tmdbId={movie.tmdbId}
            stored={movie.available}
          />
        }
      />
      <CastAndCrew cast={details.cast} crew={details.crew} />
      <SimilarTitles titles={details.similarTitles} />
    </>
  )
}
