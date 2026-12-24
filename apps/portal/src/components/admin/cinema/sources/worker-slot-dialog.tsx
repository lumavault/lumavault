// Dialogs for inspecting an individual worker slot or queued job and the overall worker pool.
import { timestampDate } from '@bufbuild/protobuf/wkt'
import {
  DownloadJobStatus,
  DownloadStep,
  RequestMode,
  SourceTransport,
  type DownloaderStatus,
  type DownloadJob,
  type LiveDownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@lumavault/ui/components/ui/dialog'
import { Progress } from '@lumavault/ui/components/ui/progress'
import { Separator } from '@lumavault/ui/components/ui/separator'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { cn } from '@lumavault/ui/lib/utils'
import { isActive } from '#/components/admin/cinema/sources/download-job-history'
import {
  AUTOMATIC_JOB_LABELS,
  jobAudioLabel,
  MODE_LABELS,
  PRIORITY_LABELS,
  STEP_LABELS,
  WAITING_FOR_TORRENT_LABEL,
} from '#/components/admin/cinema/sources/download-job-labels'
import { JobStatusBadge } from '#/components/admin/cinema/sources/download-jobs-columns'
import {
  classifyQueueTier,
  isAutomaticJob,
  targetBadgeLabel,
  tierMetaFor,
  type EnrichedJob,
  type QueuedTierGroup,
  type WorkerSlot,
} from '#/components/admin/cinema/sources/download-queue-model'
import { JobPoster } from '#/components/admin/cinema/sources/job-poster'
import { runningJobProgress } from '#/components/admin/cinema/sources/running-job-progress'
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CpuIcon,
  ExternalLinkIcon,
  HardDriveDownloadIcon,
  RadioIcon,
  UsersIcon,
  XCircleIcon,
} from 'lucide-react'

const PIPELINE_STEPS: readonly DownloadStep[] = [
  DownloadStep.WAITING_FOR_DISK,
  DownloadStep.CONNECTING,
  DownloadStep.DOWNLOADING,
  DownloadStep.PREPARING_PLAYBACK,
  DownloadStep.WAITING_FOR_CONVERSION,
  DownloadStep.CONVERTING,
  DownloadStep.CONVERTING_AUDIO,
  DownloadStep.EXTRACTING_SUBTITLES,
  DownloadStep.SAVING,
]

function stepRank(step: DownloadStep): number {
  return PIPELINE_STEPS.indexOf(step)
}

function transportLabel(transport: SourceTransport): string {
  switch (transport) {
    case SourceTransport.BITTORRENT:
      return 'BitTorrent'
    case SourceTransport.HTTPS:
      return 'HTTPS'
    default:
      return 'Unknown'
  }
}

export interface InspectedJob {
  entry: EnrichedJob
  slotNumber?: number
  queuePosition?: number
}

interface WorkerSlotDialogProps {
  inspected: InspectedJob | null
  live: LiveDownloadJob | undefined
  onClose: () => void
  onOpenTimeline: (job: DownloadJob) => void
  onCancel: (job: DownloadJob) => void
}

export function WorkerSlotDialog({
  inspected,
  live,
  onClose,
  onOpenTimeline,
  onCancel,
}: WorkerSlotDialogProps) {
  const entry = inspected?.entry ?? null
  const job = entry?.job ?? null
  const enrichment = entry?.enrichment
  const tier =
    job && enrichment ? tierMetaFor(classifyQueueTier(job, enrichment)) : null
  const activeCandidate = job ? job.candidates[job.attempts] : undefined
  const progress = job ? runningJobProgress(job, live) : null
  const currentStepIdx = job ? stepRank(job.step) : -1
  const targetLabel = job ? targetBadgeLabel(job) : null

  return (
    <Dialog
      open={inspected !== null}
      onOpenChange={(open) => !open && onClose()}
    >
      <DialogContent className="sm:max-w-xl">
        {job && entry && enrichment && tier ? (
          <>
            <DialogHeader>
              <div className="flex items-start gap-4">
                <JobPoster
                  job={job}
                  posterUrl={entry.artwork?.posterUrl}
                  className="w-20 shrink-0 shadow-sm"
                />
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {inspected?.slotNumber !== undefined ? (
                      <Badge variant="secondary" className="font-mono text-xs">
                        Slot {inspected.slotNumber}
                      </Badge>
                    ) : null}
                    {inspected?.queuePosition !== undefined ? (
                      <Badge variant="secondary" className="font-mono text-xs">
                        Queue #{inspected.queuePosition}
                      </Badge>
                    ) : null}
                    {job.waitingForTorrent ? (
                      <Badge variant="outline" className="text-xs">
                        {WAITING_FOR_TORRENT_LABEL}
                      </Badge>
                    ) : null}
                    <Badge
                      variant="outline"
                      className={cn('border font-semibold', tier.badgeClass)}
                    >
                      Tier {tier.rank} · {tier.label}
                    </Badge>
                    {targetLabel ? (
                      <Badge variant="outline">{targetLabel}</Badge>
                    ) : null}
                  </div>
                  <DialogTitle className="truncate text-base">
                    {job.displayTitle}
                  </DialogTitle>
                  <DialogDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <JobStatusBadge status={job.status} />
                    <span>
                      {isAutomaticJob(job)
                        ? AUTOMATIC_JOB_LABELS[job.kind]
                        : enrichment.mode === RequestMode.UNSPECIFIED
                          ? `${PRIORITY_LABELS[job.priority]} priority`
                          : `${MODE_LABELS[enrichment.mode]} · ${PRIORITY_LABELS[job.priority]} priority`}
                    </span>
                    {enrichment.serving ? (
                      <Badge variant="default" className="gap-1">
                        <RadioIcon className="size-3" />
                        Serving relay
                      </Badge>
                    ) : null}
                    {enrichment.stalled ? (
                      <Badge variant="destructive" className="gap-1">
                        <AlertTriangleIcon className="size-3" />
                        Stalled
                      </Badge>
                    ) : null}
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>

            <div className="flex flex-col gap-4">
              {job.status === DownloadJobStatus.DOWNLOADING ? (
                <div className="flex flex-col gap-2 rounded-lg border bg-muted/25 p-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-foreground">
                      Pipeline stage
                    </span>
                    <span className="text-muted-foreground">
                      {job.step === DownloadStep.UNSPECIFIED
                        ? 'Claimed, waiting for first report'
                        : STEP_LABELS[job.step]}
                    </span>
                  </div>
                  <ol className="grid grid-cols-3 gap-1.5">
                    {PIPELINE_STEPS.map((step, idx) => {
                      const done = currentStepIdx > idx
                      const current = currentStepIdx === idx
                      return (
                        <li
                          key={step}
                          className={cn(
                            'flex flex-col items-center gap-1 rounded-md border px-1.5 py-1.5 text-center text-[11px] leading-tight',
                            current &&
                              'border-primary bg-primary/10 font-medium text-foreground',
                            done &&
                              'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
                            !done &&
                              !current &&
                              'border-border/60 text-muted-foreground',
                          )}
                        >
                          {done ? (
                            <CheckCircle2Icon className="size-3.5 shrink-0" />
                          ) : (
                            <span
                              className={cn(
                                'size-2 rounded-full',
                                current
                                  ? 'animate-pulse bg-primary'
                                  : 'bg-muted-foreground/40',
                              )}
                            />
                          )}
                          <span className="line-clamp-2">
                            {STEP_LABELS[step]}
                          </span>
                        </li>
                      )
                    })}
                  </ol>
                  <div className="mt-1 flex flex-col gap-1">
                    <div className="flex items-center justify-between text-xs lv-num">
                      <span className="text-muted-foreground">
                        {progress?.detail
                          ? `${progress.label} · ${progress.detail}`
                          : progress?.label}
                      </span>
                      <span className="font-medium">
                        {progress?.percent == null
                          ? '—'
                          : `${progress.percent.toFixed(1)}%`}
                      </span>
                    </div>
                    <Progress
                      value={progress?.percent ?? 0}
                      aria-label={`${job.displayTitle} slot progress`}
                    />
                  </div>
                </div>
              ) : null}

              {job.error ? (
                <StatusAlert variant="destructive" description={job.error} />
              ) : null}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1 rounded-lg border p-3">
                  <span className="text-xs font-medium text-muted-foreground">
                    Active source
                  </span>
                  {activeCandidate ? (
                    <>
                      <span className="text-sm font-medium">
                        {activeCandidate.sourceName}
                      </span>
                      <span className="line-clamp-2 text-xs text-muted-foreground">
                        {activeCandidate.streamTitle}
                      </span>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        <Badge variant="outline" className="text-[11px]">
                          {transportLabel(activeCandidate.transport)}
                        </Badge>
                        {activeCandidate.resolutionHeight ? (
                          <Badge variant="outline" className="text-[11px]">
                            {activeCandidate.resolutionHeight}p
                          </Badge>
                        ) : null}
                        {activeCandidate.seeders !== undefined ? (
                          <Badge variant="outline" className="text-[11px]">
                            {activeCandidate.seeders} seeders
                          </Badge>
                        ) : null}
                        {activeCandidate.sizeBytes !== undefined ? (
                          <Badge variant="outline" className="text-[11px]">
                            {formatBytes(activeCandidate.sizeBytes)}
                          </Badge>
                        ) : null}
                      </div>
                    </>
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      {job.candidates.length === 0
                        ? 'Finding and ranking sources...'
                        : 'No candidate selected'}
                    </span>
                  )}
                </div>

                <div className="flex flex-col gap-1.5 rounded-lg border p-3 text-xs">
                  <span className="font-medium text-muted-foreground">
                    Job metadata
                  </span>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Candidates</span>
                    <span className="font-medium lv-num">
                      {job.candidates.length} ranked · {job.attempts} failed
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Audio</span>
                    <span className="text-right font-medium">
                      {jobAudioLabel(job)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Requested by</span>
                    <span className="inline-flex items-center gap-1 truncate font-medium">
                      {enrichment.requesters.length > 0 ? (
                        <>
                          <UsersIcon className="size-3 text-muted-foreground" />
                          {enrichment.requesters.join(', ')}
                        </>
                      ) : isAutomaticJob(job) ? (
                        AUTOMATIC_JOB_LABELS[job.kind]
                      ) : (
                        '—'
                      )}
                    </span>
                  </div>
                  {job.createdAt ? (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">Queued at</span>
                      <span className="font-medium lv-num">
                        {timestampDate(job.createdAt).toLocaleTimeString()}
                      </span>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>

            <Separator />

            <DialogFooter className="gap-2 sm:justify-between">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  onClose()
                  onOpenTimeline(job)
                }}
              >
                <ExternalLinkIcon data-icon="inline-start" />
                Full timeline & sources
              </Button>
              <div className="flex items-center gap-2">
                {isActive(job) ? (
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={() => {
                      onClose()
                      onCancel(job)
                    }}
                  >
                    <XCircleIcon data-icon="inline-start" />
                    Cancel download
                  </Button>
                ) : null}
                <Button type="button" variant="secondary" onClick={onClose}>
                  Close
                </Button>
              </div>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

interface WorkerInfoDialogProps {
  open: boolean
  onClose: () => void
  slots: WorkerSlot[]
  /** Unset while the downloader's status is unknown. */
  downloader: DownloaderStatus | undefined
  tiers: QueuedTierGroup[]
}

export function WorkerInfoDialog({
  open,
  onClose,
  slots,
  downloader,
  tiers,
}: WorkerInfoDialogProps) {
  const occupied = slots.filter((slot) => slot.job !== null)
  const totalQueued = tiers.reduce((sum, group) => sum + group.items.length, 0)

  let downloadedTotal = 0n
  let expectedTotal = 0n
  for (const slot of occupied) {
    if (!slot.job) continue
    downloadedTotal += slot.job.job.downloadedBytes
    expectedTotal += slot.job.job.totalBytes ?? slot.job.job.downloadedBytes
  }
  const utilization =
    downloader && downloader.slotCount > 0
      ? Math.round((downloader.slotsInUse / downloader.slotCount) * 100)
      : null

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CpuIcon className="size-4 text-primary" />
            Downloader worker pool
          </DialogTitle>
          <DialogDescription>
            {downloader
              ? 'Slot use as the downloader last reported it.'
              : 'The downloader has not reported in the last 30 seconds.'}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg border bg-muted/25 p-3">
              <div className="text-xs text-muted-foreground">Active slots</div>
              <div className="mt-0.5 text-lg font-semibold lv-num">
                {downloader
                  ? `${downloader.slotsInUse} / ${downloader.slotCount}`
                  : '—'}
              </div>
            </div>
            <div className="rounded-lg border bg-muted/25 p-3">
              <div className="text-xs text-muted-foreground">Idle slots</div>
              <div className="mt-0.5 text-lg font-semibold lv-num">
                {downloader
                  ? Math.max(downloader.slotCount - downloader.slotsInUse, 0)
                  : '—'}
              </div>
            </div>
            <div className="rounded-lg border bg-muted/25 p-3">
              <div className="text-xs text-muted-foreground">Queued jobs</div>
              <div className="mt-0.5 text-lg font-semibold lv-num">
                {totalQueued}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-1.5 rounded-lg border p-3">
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <HardDriveDownloadIcon className="size-3.5 text-muted-foreground" />
                Slot utilization & in-flight transfer
              </span>
              <span className="text-muted-foreground lv-num">
                {utilization === null ? '—' : `${utilization}% busy`}
              </span>
            </div>
            <Progress
              value={utilization ?? 0}
              aria-label="Worker slot utilization"
            />
            <div className="text-xs text-muted-foreground lv-num">
              {expectedTotal > 0n
                ? `${formatBytes(downloadedTotal)} downloaded of ${formatBytes(expectedTotal)} in flight`
                : 'No bytes currently in flight'}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              Queue depth by claim tier
            </span>
            <div className="flex flex-col gap-1.5">
              {tiers.map(({ tier, items }) => (
                <div
                  key={tier.key}
                  className="flex items-center justify-between rounded-md border px-2.5 py-1.5 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        'inline-flex size-5 items-center justify-center rounded border text-[11px] font-bold',
                        tier.badgeClass,
                      )}
                    >
                      {tier.rank}
                    </span>
                    <span className="font-medium">{tier.label}</span>
                    <span className="text-muted-foreground">
                      {tier.subtitle}
                    </span>
                  </div>
                  <Badge variant="secondary" className="lv-num">
                    {items.length}
                  </Badge>
                </div>
              ))}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
