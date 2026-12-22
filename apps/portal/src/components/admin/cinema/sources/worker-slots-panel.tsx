// Visual grid of downloader worker slots with poster art, live progress, and inspection dialogs.
import {
  DownloadStep,
  RequestMode,
  type DownloaderStatus,
  type DownloadJob,
  type LiveDownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import { TruncatedText } from '@lumavault/ui/components/ui/custom/truncated-text'
import { Progress } from '@lumavault/ui/components/ui/progress'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { formatSpeed, formatTimeLeft } from '@lumavault/ui/lib/format-speed'
import { cn } from '@lumavault/ui/lib/utils'
import {
  MODE_LABELS,
  STEP_LABELS,
} from '#/components/admin/cinema/sources/download-job-labels'
import {
  classifyQueueTier,
  runningJobPercent,
  targetBadgeLabel,
  tierMetaFor,
  type EnrichedJob,
  type QueuedJobEntry,
  type WorkerSlot,
} from '#/components/admin/cinema/sources/download-queue-model'
import { DownloaderHealth } from '#/components/admin/cinema/sources/downloader-health'
import { JobPoster } from '#/components/admin/cinema/sources/job-poster'
import {
  AlertTriangleIcon,
  CpuIcon,
  InfoIcon,
  ListTreeIcon,
  RadioIcon,
  XIcon,
  ZapIcon,
} from 'lucide-react'

interface WorkerSlotsPanelProps {
  slots: WorkerSlot[]
  /** Unset while the downloader's status is unknown. */
  downloader: DownloaderStatus | undefined
  liveJobs: ReadonlyMap<string, LiveDownloadJob>
  nextQueued: QueuedJobEntry | null
  onInspectWorker: () => void
  onInspectSlot: (entry: EnrichedJob, slotNumber: number) => void
  onOpenTimeline: (job: DownloadJob) => void
  onCancel: (job: DownloadJob) => void
}

export function WorkerSlotsPanel({
  slots,
  downloader,
  liveJobs,
  nextQueued,
  onInspectWorker,
  onInspectSlot,
  onOpenTimeline,
  onCancel,
}: WorkerSlotsPanelProps) {
  const firstIdleIndex = slots.findIndex((slot) => slot.job === null)

  let inFlightDownloaded = 0n
  let inFlightTotal = 0n
  for (const slot of slots) {
    if (!slot.job) continue
    inFlightDownloaded += slot.job.job.downloadedBytes
    inFlightTotal += slot.job.job.totalBytes ?? slot.job.job.downloadedBytes
  }

  return (
    <section aria-label="Downloader workers" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex size-8 items-center justify-center rounded-md border bg-background">
            <CpuIcon className="size-4 text-primary" />
          </div>
          <div className="flex flex-col">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold">Downloader worker</span>
              <WorkerStateBadge downloader={downloader} />
            </div>
            <span className="text-xs text-muted-foreground lv-num">
              {inFlightTotal > 0n
                ? `${formatBytes(inFlightDownloaded)} / ${formatBytes(inFlightTotal)} in flight`
                : 'Nothing in flight'}
            </span>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onInspectWorker}
        >
          <InfoIcon data-icon="inline-start" />
          Worker details
        </Button>
      </div>

      <DownloaderHealth downloader={downloader} />

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {slots.map((slot) => {
          const slotNumber = slot.index + 1
          if (!slot.job) {
            const showNextUp = slot.index === firstIdleIndex && nextQueued
            return (
              <div
                key={slot.index}
                className="flex min-h-36 flex-col justify-between rounded-lg border border-dashed bg-muted/15 p-3 text-muted-foreground"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-medium">
                    Slot {slotNumber}
                  </span>
                  <Badge variant="outline" className="text-[11px] font-normal">
                    Idle
                  </Badge>
                </div>
                <div className="my-auto flex flex-col items-center justify-center py-3 text-center">
                  {showNextUp ? (
                    <>
                      <span className="text-[11px] tracking-wider text-muted-foreground/80 uppercase">
                        Next in line
                      </span>
                      <span className="mt-0.5 line-clamp-1 text-xs font-medium text-foreground">
                        {nextQueued.job.displayTitle}
                      </span>
                    </>
                  ) : (
                    <span className="text-xs text-muted-foreground/80">
                      Ready for incoming job
                    </span>
                  )}
                </div>
                <div className="h-6" />
              </div>
            )
          }

          return (
            <OccupiedSlotCard
              key={slot.job.job.id}
              slotNumber={slotNumber}
              entry={slot.job}
              live={liveJobs.get(slot.job.job.id)}
              onInspect={() => onInspectSlot(slot.job!, slotNumber)}
              onOpenTimeline={() => onOpenTimeline(slot.job!.job)}
              onCancel={() => onCancel(slot.job!.job)}
            />
          )
        })}
      </div>
    </section>
  )
}

function WorkerStateBadge({
  downloader,
}: {
  downloader: DownloaderStatus | undefined
}) {
  if (!downloader) {
    return (
      <Badge variant="outline" className="gap-1.5">
        <span className="size-1.5 rounded-full bg-amber-500" />
        Unknown
      </Badge>
    )
  }
  const working = downloader.slotsInUse > 0
  return (
    <Badge variant={working ? 'default' : 'outline'} className="gap-1.5">
      <span
        className={cn(
          'size-1.5 rounded-full',
          working ? 'animate-pulse bg-emerald-400' : 'bg-muted-foreground/60',
        )}
      />
      {working ? 'Working' : 'Idle'}
    </Badge>
  )
}

interface OccupiedSlotCardProps {
  slotNumber: number
  entry: EnrichedJob
  live: LiveDownloadJob | undefined
  onInspect: () => void
  onOpenTimeline: () => void
  onCancel: () => void
}

function OccupiedSlotCard({
  slotNumber,
  entry,
  live,
  onInspect,
  onOpenTimeline,
  onCancel,
}: OccupiedSlotCardProps) {
  const { job, enrichment, artwork } = entry
  const stats = live?.stats
  const conversion = live?.conversion
  const tier = tierMetaFor(classifyQueueTier(job, enrichment))
  const percent = runningJobPercent(job, live)
  const candidate = job.candidates[job.attempts]
  const targetLabel = targetBadgeLabel(job)
  const bgArt = artwork?.backdropUrl || artwork?.posterUrl

  return (
    <article
      aria-label={`Slot ${slotNumber}: ${job.displayTitle}`}
      className="relative flex flex-col justify-between gap-3 overflow-hidden rounded-lg border bg-card p-3 shadow-xs transition-colors hover:border-primary/40"
    >
      {bgArt ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.07] dark:opacity-[0.12]"
          style={{
            backgroundImage: `url(${bgArt})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
          }}
        />
      ) : null}

      <div className="relative flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 rounded-md border bg-background/80 px-1.5 py-0.5 font-mono text-[11px] font-semibold">
            <span
              className={cn(
                'size-1.5 rounded-full',
                enrichment.stalled
                  ? 'bg-destructive'
                  : 'animate-pulse bg-emerald-500',
              )}
            />
            Slot {slotNumber}
          </span>
          <Badge
            variant="outline"
            className={cn(
              'border px-1.5 text-[11px] font-semibold',
              tier.badgeClass,
            )}
          >
            {tier.rank}
          </Badge>
          {enrichment.mode === RequestMode.ASAP ? (
            <Badge variant="secondary" className="gap-1 px-1.5 text-[11px]">
              <ZapIcon className="size-2.5" />
              {MODE_LABELS[enrichment.mode]}
            </Badge>
          ) : null}
        </div>

        <div className="flex items-center gap-1">
          {enrichment.stalled ? (
            <Badge variant="destructive" className="gap-1 px-1.5 text-[11px]">
              <AlertTriangleIcon className="size-2.5" />
              Stalled
            </Badge>
          ) : enrichment.serving ? (
            <Badge variant="default" className="gap-1 px-1.5 text-[11px]">
              <RadioIcon className="size-2.5" />
              Serving
            </Badge>
          ) : (
            <Badge variant="secondary" className="px-1.5 text-[11px]">
              {job.step === DownloadStep.UNSPECIFIED
                ? 'Starting'
                : STEP_LABELS[job.step]}
            </Badge>
          )}
        </div>
      </div>

      <div className="relative flex gap-3">
        <JobPoster
          job={job}
          posterUrl={artwork?.posterUrl}
          className="w-16 shrink-0 shadow-xs"
        >
          {targetLabel ? (
            <span className="absolute right-1 bottom-1 rounded bg-black/75 px-1 py-0.5 text-[10px] font-semibold text-white">
              {targetLabel}
            </span>
          ) : null}
        </JobPoster>

        <div className="flex min-w-0 flex-1 flex-col justify-between gap-1.5">
          <div className="flex flex-col gap-0.5">
            <h4 className="text-sm leading-tight font-semibold">
              <TruncatedText>{job.displayTitle}</TruncatedText>
            </h4>
            <TruncatedText className="text-xs text-muted-foreground">
              {candidate
                ? `${candidate.sourceName}${candidate.resolutionHeight ? ` · ${candidate.resolutionHeight}p` : ''}${candidate.seeders !== undefined ? ` · ${candidate.seeders} seeds` : ''}`
                : 'Selecting source...'}
            </TruncatedText>
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[11px] lv-num">
              <span className="truncate text-muted-foreground">
                {conversion
                  ? 'Converting'
                  : job.totalBytes && job.totalBytes > 0n
                    ? `${formatBytes(job.downloadedBytes)} / ${formatBytes(job.totalBytes)}`
                    : job.downloadedBytes > 0n
                      ? formatBytes(job.downloadedBytes)
                      : 'Preparing...'}
              </span>
              <span className="font-semibold">
                {percent === null ? '—' : `${Math.round(percent)}%`}
              </span>
            </div>
            <Progress
              value={percent ?? 0}
              aria-label={`Slot ${slotNumber} ${job.displayTitle} progress`}
            />
            {conversion ? (
              conversion.secondsLeft === undefined ? null : (
                <span className="text-[11px] text-muted-foreground lv-num">
                  {formatTimeLeft(conversion.secondsLeft)}
                </span>
              )
            ) : stats ? (
              <span className="text-[11px] text-muted-foreground lv-num">
                {formatSpeed(stats.bytesPerSecond)}
                {stats.secondsLeft === undefined
                  ? ''
                  : ` · ${formatTimeLeft(stats.secondsLeft)}`}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="relative flex items-center justify-between gap-1.5 border-t pt-2">
        <Button
          type="button"
          variant="secondary"
          size="xs"
          onClick={onInspect}
          aria-label={`Slot details for ${job.displayTitle}`}
        >
          <InfoIcon data-icon="inline-start" />
          Slot details
        </Button>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Timeline for ${job.displayTitle}`}
            onClick={onOpenTimeline}
          >
            <ListTreeIcon />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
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
