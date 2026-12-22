// Tier-list style priority queue displaying queued download jobs in claim order with poster art.
import * as React from 'react'
import {
  RequestMode,
  type DownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import { cn } from '@lumavault/ui/lib/utils'
import {
  AUTOMATIC_JOB_LABELS,
  MODE_LABELS,
  WAITING_FOR_TORRENT_LABEL,
} from '#/components/admin/cinema/sources/download-job-labels'
import {
  groupQueuedByTitle,
  isAutomaticJob,
  targetBadgeLabel,
  type QueuedJobEntry,
  type QueuedTierGroup,
} from '#/components/admin/cinema/sources/download-queue-model'
import { JobPoster } from '#/components/admin/cinema/sources/job-poster'
import {
  QueuedEpisodeList,
  QueuedSeriesCard,
} from '#/components/admin/cinema/sources/queue-series-group'
import {
  ClockIcon,
  InfoIcon,
  LayersIcon,
  SearchIcon,
  XIcon,
  ZapIcon,
} from 'lucide-react'

interface QueueTierListProps {
  tiers: QueuedTierGroup[]
  onInspect: (entry: QueuedJobEntry) => void
  onCancel: (job: DownloadJob) => void
}

export function QueueTierList({
  tiers,
  onInspect,
  onCancel,
}: QueueTierListProps) {
  const totalQueued = tiers.reduce((sum, group) => sum + group.items.length, 0)
  const [openGroups, setOpenGroups] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  )

  function toggleGroup(key: string) {
    setOpenGroups((current) => {
      const next = new Set(current)
      if (!next.delete(key)) {
        next.add(key)
      }
      return next
    })
  }

  return (
    <section aria-label="Priority queue" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <LayersIcon className="size-4 text-muted-foreground" />
          <h3 className="text-sm font-semibold">Priority queue</h3>
          <Badge variant="secondary" className="lv-num">
            {totalQueued} queued
          </Badge>
        </div>
        <span className="text-xs text-muted-foreground">
          Claimed top-to-bottom, oldest first within each tier. Tier S preempts
          Download slots. Other jobs download one at a time per torrent.
        </span>
      </div>

      {/* A fixed height, so a long queue scrolls here and never stretches the page. */}
      <div className="flex max-h-[26rem] flex-col divide-y overflow-y-auto rounded-lg border">
        {tiers.map(({ tier, items }) => (
          <div
            key={tier.key}
            aria-label={`Tier ${tier.rank}: ${tier.label}`}
            className="flex flex-col sm:flex-row"
          >
            <div
              className={cn(
                'flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2.5 sm:w-32 sm:flex-col sm:justify-center sm:border-r sm:border-b-0 sm:py-4 sm:text-center',
                tier.railClass,
              )}
            >
              <div className="flex items-center gap-2 sm:flex-col sm:gap-0.5">
                <span className="text-2xl leading-none font-black tracking-tight">
                  {tier.rank}
                </span>
                <span className="text-xs font-semibold">{tier.label}</span>
              </div>
              <div className="flex items-center gap-1.5 sm:flex-col sm:gap-1">
                <span className="hidden text-[11px] leading-tight opacity-80 sm:inline">
                  {tier.subtitle}
                </span>
                <Badge
                  variant="outline"
                  className="border-current/25 bg-background/50 px-1.5 text-[11px] lv-num"
                >
                  {items.length}
                </Badge>
              </div>
            </div>

            <div className="flex flex-1 items-center bg-muted/15 p-3">
              {items.length === 0 ? (
                <span className="text-xs text-muted-foreground/75">
                  No jobs waiting in Tier {tier.rank}.
                </span>
              ) : (
                <div className="flex w-full flex-wrap gap-2.5">
                  {groupQueuedByTitle(items).map((group) => {
                    const first = group.items[0]!
                    if (group.items.length === 1) {
                      return (
                        <QueuedPosterCard
                          key={group.key}
                          entry={first}
                          onInspect={() => onInspect(first)}
                          onCancel={() => onCancel(first.job)}
                        />
                      )
                    }
                    const groupKey = `${tier.key}:${group.key}`
                    const isOpen = openGroups.has(groupKey)
                    return (
                      <React.Fragment key={group.key}>
                        <QueuedSeriesCard
                          group={group}
                          isOpen={isOpen}
                          onToggle={() => toggleGroup(groupKey)}
                        />
                        {isOpen ? (
                          <QueuedEpisodeList
                            group={group}
                            onInspect={onInspect}
                            onCancel={onCancel}
                          />
                        ) : null}
                      </React.Fragment>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

interface QueuedPosterCardProps {
  entry: QueuedJobEntry
  onInspect: () => void
  onCancel: () => void
}

function QueuedPosterCard({
  entry,
  onInspect,
  onCancel,
}: QueuedPosterCardProps) {
  const { job, enrichment, artwork, queuePosition } = entry
  const targetLabel = targetBadgeLabel(job)
  const findingSources = job.candidates.length === 0
  const isRelay = enrichment.mode === RequestMode.ASAP

  return (
    <article
      aria-label={`Queue #${queuePosition}: ${job.displayTitle}`}
      className="group flex w-36 flex-col overflow-hidden rounded-lg border bg-card shadow-xs transition-colors hover:border-primary/40"
    >
      <div className="relative">
        <JobPoster
          job={job}
          posterUrl={artwork?.posterUrl}
          className="w-full rounded-none border-0 border-b"
        >
          <span className="absolute top-1.5 left-1.5 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[11px] font-bold text-white shadow-xs">
            #{queuePosition}
          </span>
          {targetLabel ? (
            <span className="absolute right-1.5 bottom-1.5 rounded bg-black/75 px-1 py-0.5 text-[10px] font-semibold text-white">
              {targetLabel}
            </span>
          ) : null}
          {isRelay ? (
            <span className="absolute top-1.5 right-1.5 inline-flex items-center gap-0.5 rounded bg-rose-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow-xs">
              <ZapIcon className="size-2.5" />
              {enrichment.mode === RequestMode.ASAP ? 'Play now' : 'Quality'}
            </span>
          ) : findingSources ? (
            <span className="absolute top-1.5 right-1.5 inline-flex items-center gap-0.5 rounded bg-amber-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow-xs">
              <SearchIcon className="size-2.5" />
              Finding
            </span>
          ) : null}
        </JobPoster>
      </div>

      <div className="flex flex-1 flex-col justify-between gap-2 p-2">
        <div className="flex flex-col gap-0.5">
          <h4
            className="line-clamp-2 text-xs leading-snug font-semibold"
            title={job.displayTitle}
          >
            {job.displayTitle}
          </h4>
          <span className="inline-flex items-center gap-1 truncate text-[11px] text-muted-foreground">
            <ClockIcon className="size-2.5 shrink-0" />
            {job.waitingForTorrent
              ? WAITING_FOR_TORRENT_LABEL
              : isAutomaticJob(job)
                ? AUTOMATIC_JOB_LABELS[job.kind]
                : enrichment.mode !== RequestMode.UNSPECIFIED
                  ? MODE_LABELS[enrichment.mode]
                  : findingSources
                    ? 'Finding sources'
                    : `${job.candidates.length} sources`}
          </span>
        </div>

        <div className="flex items-center justify-between gap-1 border-t pt-1.5">
          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="h-6 flex-1 px-1.5 text-[11px]"
            aria-label={`Queue details for ${job.displayTitle}`}
            onClick={onInspect}
          >
            <InfoIcon data-icon="inline-start" />
            Details
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="size-6 shrink-0"
            aria-label={`Cancel ${job.displayTitle}`}
            onClick={onCancel}
          >
            <XIcon />
          </Button>
        </div>
      </div>
    </article>
  )
}
