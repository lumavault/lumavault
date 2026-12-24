import type * as React from 'react'
import type { Episode } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { TruncatedText } from '@lumavault/ui/components/ui/custom/truncated-text'
import { DropdownMenuItem } from '@lumavault/ui/components/ui/dropdown-menu'
import { cn } from '@lumavault/ui/lib/utils'
import { AutoQueuedNote } from '#/components/sources/auto-queued-note'
import { EpisodeRequest } from '#/components/sources/episode-request'
import { MoreMenu } from '#/components/sources/more-menu'
import type { RequestStatuses } from '#/components/sources/use-request-status'
import type { Requestable } from '#/components/sources/use-requestable'
import { NOT_AVAILABLE_ART_CLASS } from '#/components/title/not-available'
import { PlayLink } from '#/components/title/play-link'
import { ProgressBar } from '#/components/title/progress-bar'
import { TitleArt } from '#/components/title/title-art'
import { useSetWatched } from '#/components/title/use-title-actions'
import { formatRuntime } from '#/lib/format'
import { CheckIcon, PlayIcon, RotateCcwIcon } from 'lucide-react'

function WatchedMenuItem({ episode }: { episode: Episode }) {
  const playable = { case: 'episodeId', value: episode.id } as const
  const watched = Boolean(episode.progress?.finished)
  const { setWatched } = useSetWatched()

  return (
    <DropdownMenuItem onClick={() => setWatched(playable, !watched)}>
      {watched ? <RotateCcwIcon /> : <CheckIcon />}
      {watched ? 'Mark unwatched' : 'Mark watched'}
    </DropdownMenuItem>
  )
}

const EPISODE_ART_CLASS = 'relative w-32 shrink-0 sm:w-48'

// The row layout shared by library episodes and episodes that can be requested.
export function EpisodeRowFrame({
  episodeNumber,
  title,
  overview,
  runtimeMinutes,
  art,
  badge,
  note,
  trailing,
}: {
  episodeNumber: number
  title: string
  overview: string
  runtimeMinutes: number
  art: React.ReactNode
  badge?: React.ReactNode
  // A line under the title, such as the auto-queued label.
  note?: React.ReactNode
  trailing: React.ReactNode
}) {
  const runtime = formatRuntime(runtimeMinutes)
  return (
    // Actions that do not fit beside a readable text column move to their own line. That line sits
    // right under the text, or under the art too on phones, where the text column is too narrow.
    <li className="flex flex-wrap items-start gap-x-4 gap-y-3 border-b border-border py-4 last:border-b-0 sm:flex-nowrap sm:gap-x-6">
      {art}
      <div className="contents sm:flex sm:min-w-0 sm:flex-1 sm:flex-wrap sm:items-start sm:gap-x-6 sm:gap-y-3 sm:self-stretch">
        <div className="flex min-w-0 flex-[1_1_8rem] flex-col gap-1 sm:flex-[1_1_16rem]">
          <div className="flex items-baseline gap-3">
            <h3 className="text-row min-w-0">
              <TruncatedText>
                <span className="text-foreground/60">{episodeNumber}.</span>{' '}
                {title}
              </TruncatedText>
            </h3>
            {badge}
            {runtime ? (
              <span className="ml-auto shrink-0 text-sm text-foreground/60">
                {runtime}
              </span>
            ) : null}
          </div>
          {note}
          {overview ? (
            <TruncatedText
              lines={3}
              className="max-w-prose text-sm text-pretty text-foreground/75"
            >
              {overview}
            </TruncatedText>
          ) : null}
        </div>
        {trailing}
      </div>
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

// An episode that cannot be played: one missing from the library, or a stored one whose file was
// removed, with dimmed art. Its request actions follow the title page rules.
function RequestableEpisodeRow({
  episode,
  tmdbSeriesId,
  statuses,
  requestable,
}: {
  episode: Episode
  tmdbSeriesId: number
  statuses: RequestStatuses
  requestable: Requestable
}) {
  const stored = episode.id !== ''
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
          className={stored ? NOT_AVAILABLE_ART_CLASS : undefined}
        >
          <ProgressBar
            progress={episode.progress}
            className="absolute inset-x-0 bottom-0"
          />
        </EpisodeArt>
      }
      badge={episode.progress?.finished ? <WatchedBadge /> : null}
      note={episode.autoQueued ? <AutoQueuedNote /> : null}
      trailing={
        <div className="flex max-w-full min-w-0 items-center gap-1 self-center">
          <EpisodeRequest
            tmdbSeriesId={tmdbSeriesId}
            seasonNumber={episode.seasonNumber}
            episodeNumber={episode.episodeNumber}
            statuses={statuses}
            titleState={episode.state}
            inLibrary={stored}
            requestable={requestable}
            autoQueued={episode.autoQueued}
            menuItems={stored ? <WatchedMenuItem episode={episode} /> : null}
          />
        </div>
      }
    />
  )
}

function EpisodeRow({
  episode,
  audioText,
}: {
  episode: Episode
  // Set when the stored copy lacks the show's main audio.
  audioText?: string
}) {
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
      note={
        <>
          {episode.autoQueued ? <AutoQueuedNote /> : null}
          {audioText ? (
            <span className="text-xs font-medium text-muted-foreground">
              {audioText}
            </span>
          ) : null}
        </>
      }
      trailing={
        <MoreMenu label={`episode ${episode.episodeNumber}`}>
          <WatchedMenuItem episode={episode} />
        </MoreMenu>
      }
    />
  )
}

// One season's episodes. statuses and checks cover the episodes that cannot be played, keyed by
// episode number for the checks. audioTexts are the notes of stored episodes about their audio.
export function EpisodeList({
  episodes,
  tmdbSeriesId,
  statuses,
  checks,
  audioTexts,
}: {
  episodes: Episode[]
  tmdbSeriesId: number
  statuses: RequestStatuses
  checks: Map<number, Requestable>
  audioTexts: Map<number, string>
}) {
  return (
    <ol aria-label="Episodes" className="flex flex-col">
      {episodes.map((episode) =>
        episode.available ? (
          <EpisodeRow
            key={episode.id}
            episode={episode}
            audioText={audioTexts.get(episode.episodeNumber)}
          />
        ) : (
          <RequestableEpisodeRow
            key={episode.id || `tmdb-${episode.episodeNumber}`}
            episode={episode}
            tmdbSeriesId={tmdbSeriesId}
            statuses={statuses}
            requestable={checks.get(episode.episodeNumber) ?? 'checking'}
          />
        ),
      )}
    </ol>
  )
}
