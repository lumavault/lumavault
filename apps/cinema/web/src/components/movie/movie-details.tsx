import type { Movie } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { ProgressBar } from '#/components/title/progress-bar'
import {
  DownloadButton,
  PlayButton,
  WatchedButton,
} from '#/components/title/title-buttons'
import { TitleHeader } from '#/components/title/title-header'
import { formatRuntime } from '#/lib/format'
import { canResume } from '#/lib/progress'

export function MovieDetails({ movie }: { movie: Movie }) {
  const playable = { case: 'movieId', value: movie.id } as const
  const resume = canResume(movie.progress)

  return (
    <TitleHeader
      title={movie.title}
      overview={movie.overview}
      meta={[
        movie.releaseYear ? String(movie.releaseYear) : '',
        formatRuntime(movie.runtimeMinutes),
      ].filter(Boolean)}
      posterUrl={movie.posterUrl}
      backdropUrl={movie.backdropUrl}
      actions={
        <>
          <PlayButton playable={playable}>
            {resume ? 'Resume' : 'Play'}
          </PlayButton>
          <WatchedButton
            playable={playable}
            watched={Boolean(movie.progress?.finished)}
          />
          <DownloadButton playable={playable} />
          {resume ? (
            <ProgressBar
              progress={movie.progress}
              className="w-40 basis-full rounded-full sm:basis-auto"
            />
          ) : null}
        </>
      }
    />
  )
}
