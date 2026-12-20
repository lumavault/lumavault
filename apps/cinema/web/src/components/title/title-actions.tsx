import {
  TitleState,
  type Movie,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { MovieRequest } from '#/components/sources/movie-request'
import { useRetryCheck } from '#/components/sources/use-request-status'
import { NotAvailableLabel } from '#/components/title/not-available'
import { PlayButton, WatchedButton } from '#/components/title/title-buttons'
import { canResume } from '#/lib/progress'
import { RotateCcwIcon } from 'lucide-react'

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

// The header note of a series outside the library. Its episodes are requested from their rows.
export function OutsideSeriesActions({ state }: { state: TitleState }) {
  const retry = useRetryCheck()
  switch (state) {
    case TitleState.REQUESTED:
      return <NotAvailableLabel className="text-base">Requested</NotAvailableLabel>
    case TitleState.COULDNT_CHECK:
      return (
        <>
          <NotAvailableLabel className="text-base">
            Couldn't check this series
          </NotAvailableLabel>
          <Button
            variant="secondary"
            onClick={() => void retry()}
            className="h-11 gap-2 px-5 text-sm font-semibold"
          >
            <RotateCcwIcon aria-hidden className="size-4" />
            Retry
          </Button>
        </>
      )
    default:
      return (
        <NotAvailableLabel className="text-base">
          Not in the library
        </NotAvailableLabel>
      )
  }
}
