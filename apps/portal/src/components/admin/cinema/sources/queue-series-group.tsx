// A series' waiting episodes in the priority queue: one card, opening to a line per episode.
import type { DownloadJob } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { TruncatedText } from '@lumavault/ui/components/ui/custom/truncated-text'
import { cn } from '@lumavault/ui/lib/utils'
import { WAITING_FOR_TORRENT_LABEL } from '#/components/admin/cinema/sources/download-job-labels'
import {
  targetBadgeLabel,
  type QueuedJobEntry,
  type QueuedTitleGroup,
} from '#/components/admin/cinema/sources/download-queue-model'
import { JobPoster } from '#/components/admin/cinema/sources/job-poster'
import { ChevronDownIcon, InfoIcon, XIcon } from 'lucide-react'

interface QueuedSeriesCardProps {
  group: QueuedTitleGroup
  isOpen: boolean
  onToggle: () => void
}

/** One card for every waiting episode of a series in a tier. */
export function QueuedSeriesCard({
  group,
  isOpen,
  onToggle,
}: QueuedSeriesCardProps) {
  const first = group.items[0]!
  const last = group.items[group.items.length - 1]!
  const firstLabel = targetBadgeLabel(first.job)
  const lastLabel = targetBadgeLabel(last.job)
  // Other titles can sit between a show's episodes, so a range would overstate its place.
  const isContiguous =
    last.queuePosition - first.queuePosition === group.items.length - 1

  return (
    <article
      aria-label={`${group.title}: ${group.items.length} episodes queued`}
      className="flex w-36 flex-col overflow-hidden rounded-lg border bg-card shadow-xs transition-colors hover:border-primary/40"
    >
      <JobPoster
        job={first.job}
        posterUrl={first.artwork?.posterUrl}
        className="w-full rounded-none border-0 border-b"
      >
        <span className="absolute top-1.5 left-1.5 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[11px] font-bold text-white shadow-xs">
          {isContiguous
            ? `#${first.queuePosition}–${last.queuePosition}`
            : `from #${first.queuePosition}`}
        </span>
        <span className="absolute right-1.5 bottom-1.5 rounded bg-black/75 px-1 py-0.5 text-[10px] font-semibold text-white">
          {group.items.length} episodes
        </span>
      </JobPoster>

      <div className="flex flex-1 flex-col justify-between gap-2 p-2">
        <div className="flex flex-col gap-0.5">
          <h4
            className="line-clamp-2 text-xs leading-snug font-semibold"
            title={group.title}
          >
            {group.title}
          </h4>
          {firstLabel && lastLabel ? (
            <TruncatedText className="text-[11px] text-muted-foreground">
              {`${firstLabel} to ${lastLabel}`}
            </TruncatedText>
          ) : null}
        </div>

        <div className="border-t pt-1.5">
          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="h-6 w-full px-1.5 text-[11px]"
            aria-expanded={isOpen}
            aria-label={`Episodes of ${group.title}`}
            onClick={onToggle}
          >
            Episodes
            <ChevronDownIcon
              data-icon="inline-end"
              className={cn('transition-transform', isOpen && 'rotate-180')}
            />
          </Button>
        </div>
      </div>
    </article>
  )
}

interface QueuedEpisodeListProps {
  group: QueuedTitleGroup
  onInspect: (entry: QueuedJobEntry) => void
  onCancel: (job: DownloadJob) => void
}

/** The episodes of an open series card, one line each, on their own row of the tier. */
export function QueuedEpisodeList({
  group,
  onInspect,
  onCancel,
}: QueuedEpisodeListProps) {
  return (
    <ul
      aria-label={`Queued episodes of ${group.title}`}
      className="flex basis-full flex-col divide-y rounded-lg border bg-card"
    >
      {group.items.map((entry) => (
        <li key={entry.job.id}>
          <article
            aria-label={`Queue #${entry.queuePosition}: ${entry.job.displayTitle}`}
            className="flex items-center gap-2 px-2 py-1"
          >
            <span className="w-9 shrink-0 font-mono text-[11px] font-bold text-muted-foreground">
              #{entry.queuePosition}
            </span>
            <span
              className="min-w-0 flex-1 truncate text-xs font-medium"
              title={entry.job.displayTitle}
            >
              {entry.job.displayTitle}
            </span>
            <span
              className={cn(
                'shrink-0 text-[11px] text-muted-foreground',
                !entry.job.waitingForTorrent && 'hidden sm:inline',
              )}
            >
              {entry.job.waitingForTorrent
                ? WAITING_FOR_TORRENT_LABEL
                : entry.job.candidates.length === 0
                  ? 'Finding sources'
                  : `${entry.job.candidates.length} sources`}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="size-6 shrink-0"
              aria-label={`Queue details for ${entry.job.displayTitle}`}
              onClick={() => onInspect(entry)}
            >
              <InfoIcon />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="size-6 shrink-0"
              aria-label={`Cancel ${entry.job.displayTitle}`}
              onClick={() => onCancel(entry.job)}
            >
              <XIcon />
            </Button>
          </article>
        </li>
      ))}
    </ul>
  )
}
