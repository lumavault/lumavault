// The titles whose quality copies the downloader still has to make or store.
import {
  CopyQueueStep,
  type CopyKind,
  type DownloadJob,
  type LiveDownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import { TruncatedText } from '@lumavault/ui/components/ui/custom/truncated-text'
import { Progress } from '@lumavault/ui/components/ui/progress'
import { formatTimeLeft } from '@lumavault/ui/lib/format-speed'
import {
  AUTOMATIC_JOB_LABELS,
  COPY_KIND_LABELS,
  COPY_QUEUE_STEP_LABELS,
  STEP_LABELS,
} from '#/components/admin/cinema/sources/download-job-labels'
import type { CopyQueueRow } from '#/components/admin/cinema/sources/download-queue-model'
import {
  runningJobProgress,
  type RunningJobProgress,
} from '#/components/admin/cinema/sources/running-job-progress'
import { FilmIcon, InfoIcon, XIcon } from 'lucide-react'

interface CopyQueueListProps {
  rows: CopyQueueRow[]
  /** False while the downloader's status is unknown, when an empty list proves nothing. */
  downloaderKnown: boolean
  liveJobs: ReadonlyMap<string, LiveDownloadJob>
  onOpenTimeline: (job: DownloadJob) => void
  onCancel: (job: DownloadJob) => void
}

export function CopyQueueList({
  rows,
  downloaderKnown,
  liveJobs,
  onOpenTimeline,
  onCancel,
}: CopyQueueListProps) {
  return (
    <section aria-label="Quality copies" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <FilmIcon className="size-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">Quality copies</h3>
        <Badge variant="secondary" className="lv-num">
          {rows.length} {rows.length === 1 ? 'title' : 'titles'}
        </Badge>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-lg border bg-muted/15 p-3 text-xs text-muted-foreground">
          {downloaderKnown
            ? 'No titles are waiting for copies.'
            : 'The downloader has not reported in the last 30 seconds.'}
        </p>
      ) : (
        <ul className="flex max-h-[26rem] flex-col divide-y overflow-y-auto rounded-lg border">
          {rows.map((row) => (
            <CopyQueueItem
              key={row.entry.jobId}
              row={row}
              live={liveJobs.get(row.entry.jobId)}
              onOpenTimeline={onOpenTimeline}
              onCancel={onCancel}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

function kindList(kinds: CopyKind[]): string {
  return kinds.map((kind) => COPY_KIND_LABELS[kind]).join(', ')
}

// An upgrade stores its original with its copies, so its bar then counts the job's bytes.
function rowProgress(
  { entry, job }: CopyQueueRow,
  live: LiveDownloadJob | undefined,
): RunningJobProgress | null {
  if (job && live?.saving) {
    return runningJobProgress(job.job, live)
  }
  if (entry.percent === undefined) {
    return null
  }
  return {
    percent: entry.percent,
    label: kindList(entry.kinds),
    detail:
      entry.secondsLeft === undefined
        ? null
        : formatTimeLeft(entry.secondsLeft),
  }
}

function CopyQueueItem({
  row,
  live,
  onOpenTimeline,
  onCancel,
}: {
  row: CopyQueueRow
  live: LiveDownloadJob | undefined
  onOpenTimeline: (job: DownloadJob) => void
  onCancel: (job: DownloadJob) => void
}) {
  const { entry } = row
  const job = row.job?.job
  const title = entry.displayTitle
  const progress = rowProgress(row, live)
  return (
    <li aria-label={title} className="flex flex-col gap-1.5 bg-card p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h4 className="min-w-0 text-sm font-semibold">
          <TruncatedText>{title}</TruncatedText>
        </h4>
        {job ? (
          <Badge variant="outline" className="shrink-0">
            {AUTOMATIC_JOB_LABELS[job.kind]}
          </Badge>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Badge
            variant={
              entry.step === CopyQueueStep.ENCODING ? 'default' : 'secondary'
            }
          >
            {job && entry.step === CopyQueueStep.UNSPECIFIED
              ? STEP_LABELS[job.step]
              : COPY_QUEUE_STEP_LABELS[entry.step]}
          </Badge>
          {job ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Details for ${title}`}
                onClick={() => onOpenTimeline(job)}
              >
                <InfoIcon />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Cancel ${title}`}
                onClick={() => onCancel(job)}
              >
                <XIcon />
              </Button>
            </>
          ) : null}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground lv-num">
        <span className="truncate">
          {progress?.label ?? kindList(entry.kinds)}
        </span>
        {progress && progress.percent !== null ? (
          <span className="shrink-0">
            <span className="font-semibold text-foreground">
              {Math.round(progress.percent)}%
            </span>
            {progress.detail ? ` · ${progress.detail}` : null}
          </span>
        ) : null}
      </div>
      {progress ? (
        <Progress
          value={progress.percent ?? 0}
          aria-label={`${title} copies progress`}
        />
      ) : null}
      {entry.laterKinds.length > 0 ? (
        <span className="text-xs text-muted-foreground">
          Then {kindList(entry.laterKinds)}
        </span>
      ) : null}
    </li>
  )
}
