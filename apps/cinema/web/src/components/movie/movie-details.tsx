import type * as React from 'react'
import type { Movie } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { MovieRequest } from '#/components/sources/movie-request'
import {
  CastAndCrew,
  type TitleCredits,
} from '#/components/title/cast-and-crew'
import { ProgressBar } from '#/components/title/progress-bar'
import { SimilarTitles } from '#/components/title/similar-titles'
import { PlayButton, WatchedButton } from '#/components/title/title-buttons'
import { TitleHeader } from '#/components/title/title-header'
import { TrailerButton } from '#/components/title/trailer-button'
import { formatRuntime } from '#/lib/format'
import { canResume } from '#/lib/progress'

// extraAction renders at the end of the button row, for actions other features add.
export function MovieDetails({
  movie,
  details,
  extraAction,
}: {
  movie: Movie
  details: TitleCredits
  extraAction?: React.ReactNode
}) {
  const playable = { case: 'movieId', value: movie.id } as const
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
        genres={details.genres.map((genre) => genre.name)}
        posterUrl={movie.posterUrl}
        backdropUrl={movie.backdropUrl}
        backdropFullUrl={movie.backdropFullUrl}
        actions={
          <>
            {movie.available ? (
              <PlayButton playable={playable}>
                {resume ? 'Resume' : 'Play'}
              </PlayButton>
            ) : (
              <MovieRequest tmdbId={movie.tmdbId} showNotAvailable />
            )}
            <WatchedButton
              playable={playable}
              watched={Boolean(movie.progress?.finished)}
            />
            <TrailerButton trailers={details.trailers} />
            {extraAction}
            {resume ? (
              <ProgressBar
                progress={movie.progress}
                className="w-40 basis-full rounded-full sm:basis-auto"
              />
            ) : null}
          </>
        }
      />
      <CastAndCrew cast={details.cast} crew={details.crew} />
      <SimilarTitles titles={details.similarTitles} />
    </>
  )
}
