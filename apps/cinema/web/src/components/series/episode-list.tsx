import type * as React from 'react'
import type { Episode } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { RequestStatus } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@lumavault/ui/components/ui/dropdown-menu'
import { cn } from '@lumavault/ui/lib/utils'
import { EpisodeRequest } from '#/components/sources/episode-request'
import {
  episodeTarget,
  useRefreshWhenReady,
  useRequestStatuses,
  type RequestStatuses,
} from '#/components/sources/use-request-status'
import {
  NOT_AVAILABLE_ART_CLASS,
  NotAvailableLabel,
} from '#/components/title/not-available'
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
        {episode.available ? (
          <DropdownMenuItem onClick={() => download(playable)}>
            <DownloadIcon />
            Download
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const EPISODE_ART_CLASS = 'relative w-32 shrink-0 sm:w-48'

// The row layout shared by library episodes and episodes that can be requested from Discover.
export function EpisodeRowFrame({
  episodeNumber,
  title,
  overview,
  runtimeMinutes,
  art,
  badge,
  trailing,
}: {
  episodeNumber: number
  title: string
  overview: string
  runtimeMinutes: number
  art: React.ReactNode
  badge?: React.ReactNode
  trailing: React.ReactNode
}) {
  const runtime = formatRuntime(runtimeMinutes)
  return (
    <li className="flex items-start gap-4 border-b border-border py-4 last:border-b-0 sm:gap-6">
      {art}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-baseline gap-3">
          <h3 className="text-row min-w-0 truncate">
            <span className="text-foreground/60">{episodeNumber}.</span> {title}
          </h3>
          {badge}
          {runtime ? (
            <span className="ml-auto shrink-0 text-sm text-foreground/60">
              {runtime}
            </span>
          ) : null}
        </div>
        {overview ? (
          <p className="line-clamp-3 max-w-prose text-sm text-pretty text-foreground/75">
            {overview}
          </p>
        ) : null}
      </div>
      {trailing}
    </li>
  )
}

// Episode art without a play link, for episodes not in the library or not available.
export function EpisodeArt({
  title,
  src,
  className,
  children,
}: {
  title: string
  src: string
  className?: string
  children?: React.ReactNode
}) {
  return (
    <TitleArt
      title={title}
      src={src}
      aspect="backdrop"
      decorative
      className={cn(EPISODE_ART_CLASS, className)}
    >
      {children}
    </TitleArt>
  )
}

function WatchedBadge() {
  return (
    <CheckIcon
      aria-label="Watched"
      className="size-4 shrink-0 self-center text-primary"
    />
  )
}

// An episode whose file was removed: dimmed art, Not available, and a Request button.
function NotAvailableEpisodeRow({
  episode,
  tmdbSeriesId,
  statuses,
}: {
  episode: Episode
  tmdbSeriesId: number
  statuses: RequestStatuses
}) {
  const status = statuses.statusOf(
    episodeTarget(tmdbSeriesId, episode.seasonNumber, episode.episodeNumber),
  )
  const active =
    status === RequestStatus.REQUESTED || status === RequestStatus.PREPARING

  return (
    <EpisodeRowFrame
      episodeNumber={episode.episodeNumber}
      title={episode.title}
      overview={episode.overview}
      runtimeMinutes={episode.runtimeMinutes}
      art={
        <EpisodeArt
          title={episode.title}
          src={episode.stillUrl}
          className={NOT_AVAILABLE_ART_CLASS}
        >
          <ProgressBar
            progress={episode.progress}
            className="absolute inset-x-0 bottom-0"
          />
        </EpisodeArt>
      }
      badge={episode.progress?.finished ? <WatchedBadge /> : null}
      trailing={
        <div className="flex shrink-0 flex-col items-end gap-2 self-center">
          {active ? null : <NotAvailableLabel />}
          <div className="flex items-center gap-1">
            <EpisodeRequest
              tmdbSeriesId={tmdbSeriesId}
              seasonNumber={episode.seasonNumber}
              episodeNumber={episode.episodeNumber}
              statuses={statuses}
            />
            <EpisodeMenu episode={episode} />
          </div>
        </div>
      }
    />
  )
}

function EpisodeRow({ episode }: { episode: Episode }) {
  const watched = Boolean(episode.progress?.finished)

  return (
    <EpisodeRowFrame
      episodeNumber={episode.episodeNumber}
      title={episode.title}
      overview={episode.overview}
      runtimeMinutes={episode.runtimeMinutes}
      art={
        <PlayLink
          playable={{ case: 'episodeId', value: episode.id }}
          aria-label={`Play episode ${episode.episodeNumber}, ${episode.title}`}
          className={`group/episode ${EPISODE_ART_CLASS} rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background`}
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
      }
      badge={watched ? <WatchedBadge /> : null}
      trailing={<EpisodeMenu episode={episode} />}
    />
  )
}

export function EpisodeList({
  episodes,
  tmdbSeriesId,
}: {
  episodes: Episode[]
  tmdbSeriesId: number
}) {
  const statuses = useRequestStatuses(
    episodes
      .filter((episode) => !episode.available)
      .map((episode) =>
        episodeTarget(
          tmdbSeriesId,
          episode.seasonNumber,
          episode.episodeNumber,
        ),
      ),
  )
  useRefreshWhenReady(statuses.anyReady)

  return (
    <ol aria-label="Episodes" className="flex flex-col">
      {episodes.map((episode) =>
        episode.available ? (
          <EpisodeRow key={episode.id} episode={episode} />
        ) : (
          <NotAvailableEpisodeRow
            key={episode.id}
            episode={episode}
            tmdbSeriesId={tmdbSeriesId}
            statuses={statuses}
          />
        ),
      )}
    </ol>
  )
}
