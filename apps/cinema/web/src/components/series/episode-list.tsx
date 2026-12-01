import type { Episode } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@lumavault/ui/components/ui/dropdown-menu'
import { PlayLink } from '#/components/title/play-link'
import { ProgressBar } from '#/components/title/progress-bar'
import { TitleArt } from '#/components/title/title-art'
import {
  useDownload,
  useSetWatched,
} from '#/components/title/use-title-actions'
import { formatRuntime } from '#/lib/format'
import {
  CheckIcon,
  DownloadIcon,
  EllipsisIcon,
  PlayIcon,
  RotateCcwIcon,
} from 'lucide-react'

function EpisodeMenu({ episode }: { episode: Episode }) {
  const playable = { case: 'episodeId', value: episode.id } as const
  const watched = Boolean(episode.progress?.finished)
  const { setWatched } = useSetWatched()
  const { download } = useDownload()

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label={`More for episode ${episode.episodeNumber}`}
          />
        }
      >
        <EllipsisIcon className="size-5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        <DropdownMenuItem onClick={() => setWatched(playable, !watched)}>
          {watched ? <RotateCcwIcon /> : <CheckIcon />}
          {watched ? 'Mark unwatched' : 'Mark watched'}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => download(playable)}>
          <DownloadIcon />
          Download
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function EpisodeRow({ episode }: { episode: Episode }) {
  const runtime = formatRuntime(episode.runtimeMinutes)
  const watched = Boolean(episode.progress?.finished)

  return (
    <li className="flex items-start gap-4 border-b border-border py-4 last:border-b-0 sm:gap-6">
      <PlayLink
        playable={{ case: 'episodeId', value: episode.id }}
        aria-label={`Play episode ${episode.episodeNumber}, ${episode.title}`}
        className="group/episode relative w-32 shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:w-48"
      >
        <TitleArt
          title={episode.title}
          src={episode.stillUrl}
          aspect="backdrop"
          decorative
        >
          <span className="absolute inset-0 flex items-center justify-center bg-scrim/40 opacity-0 transition-opacity group-hover/episode:opacity-100 group-focus-visible/episode:opacity-100 motion-reduce:transition-none">
            <PlayIcon className="size-8 fill-current" />
          </span>
          <ProgressBar
            progress={episode.progress}
            className="absolute inset-x-0 bottom-0"
          />
        </TitleArt>
      </PlayLink>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-baseline gap-3">
          <h3 className="text-row min-w-0 truncate">
            <span className="text-foreground/60">{episode.episodeNumber}.</span>{' '}
            {episode.title}
          </h3>
          {watched ? (
            <CheckIcon
              aria-label="Watched"
              className="size-4 shrink-0 self-center text-primary"
            />
          ) : null}
          {runtime ? (
            <span className="ml-auto shrink-0 text-sm text-foreground/60">
              {runtime}
            </span>
          ) : null}
        </div>
        {episode.overview ? (
          <p className="line-clamp-3 max-w-prose text-sm text-pretty text-foreground/75">
            {episode.overview}
          </p>
        ) : null}
      </div>
      <EpisodeMenu episode={episode} />
    </li>
  )
}

export function EpisodeList({ episodes }: { episodes: Episode[] }) {
  return (
    <ol aria-label="Episodes" className="flex flex-col">
      {episodes.map((episode) => (
        <EpisodeRow key={episode.id} episode={episode} />
      ))}
    </ol>
  )
}
