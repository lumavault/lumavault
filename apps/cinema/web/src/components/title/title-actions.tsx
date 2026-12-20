import {
  TitleState,
  type Movie,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { MovieRequest } from '#/components/sources/movie-request'
import {
  PlayButton,
  RetryButton,
  WatchedButton,
} from '#/components/title/title-buttons'
import { canResume } from '#/lib/progress'

// A movie's actions by its title call state: Play and Watched once playable, otherwise its request
// actions. movie is the library movie, left out for a movie outside the library.
export function MovieActions({
  tmdbId,
  state,
  movie,
}: {
  tmdbId: number
  state: TitleState
  movie?: Movie
}) {
  if (movie && state === TitleState.PLAYABLE) {
    const playable = { case: 'movieId', value: movie.id } as const
    return (
      <>
        <PlayButton playable={playable}>
          {canResume(movie.progress) ? 'Resume' : 'Play'}
        </PlayButton>
        <WatchedButton
          playable={playable}
          watched={Boolean(movie.progress?.finished)}
        />
      </>
    )
  }
  return (
    <MovieRequest
      tmdbId={tmdbId}
      titleState={state}
      inLibrary={movie !== undefined}
    />
  )
}

function SeriesNote({ children }: { children: string }) {
  return (
    <span className="text-base font-medium text-muted-foreground">
      {children}
    </span>
  )
}

// The header note of a series outside the library. Its episodes are requested from their rows.
export function OutsideSeriesActions({ state }: { state: TitleState }) {
  switch (state) {
    case TitleState.REQUESTED:
      return <SeriesNote>Requested</SeriesNote>
    case TitleState.COULDNT_CHECK:
      return (
        <>
          <SeriesNote>Couldn't check this series</SeriesNote>
          <RetryButton />
        </>
      )
    default:
      return <SeriesNote>Not in the library</SeriesNote>
  }
}
