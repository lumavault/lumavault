// The titles whose quality copies the downloader still has to make or store.
import {
  CopyKind,
  CopyQueueStep,
  type CopyQueueFile,
  type DownloadJob,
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
  savingProgress,
  type RunningJobProgress,
} from '#/components/admin/cinema/sources/running-job-progress'
import { formatDurationMs } from '#/lib/format'
import { FilmIcon, InfoIcon, XIcon } from 'lucide-react'

interface CopyQueueListProps {
  rows: CopyQueueRow[]
  /** False while the downloader's status is unknown, when an empty list proves nothing. */
  downloaderKnown: boolean
  onOpenTimeline: (job: DownloadJob) => void
  onCancel: (job: DownloadJob) => void
}

export function CopyQueueList({
  rows,
  downloaderKnown,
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
              onOpenTimeline={onOpenTimeline}
              onCancel={onCancel}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

/** What a file's row says, with a bar unless the file has nothing more to do now. */
function fileProgress(
  { state }: CopyQueueFile,
  step: CopyQueueStep,
): RunningJobProgress & { bar: boolean } {
  switch (state.case) {
    case 'encoding': {
      const { percent, secondsLeft } = state.value
      return {
        // An encode that waits for its turn keeps how far it is.
        label: step === CopyQueueStep.WAITING ? 'Waiting' : 'Making',
        percent,
        detail: secondsLeft === undefined ? null : formatTimeLeft(secondsLeft),
        bar: true,
      }
    }
    case 'made':
      return { label: 'Made', percent: null, detail: null, bar: false }
    case 'saving':
      return { ...savingProgress(state.value), bar: true }
    case 'storedInMs':
      return {
        label: `Stored in ${formatDurationMs(state.value)}`,
        percent: null,
        detail: null,
        bar: false,
      }
    case undefined:
      return { label: 'Waiting', percent: null, detail: null, bar: true }
  }
}

const HEVC_KINDS = [CopyKind.HEVC_4K, CopyKind.HEVC_1080P, CopyKind.HEVC_720P]

/** Whether one encode makes both files, and has not finished: one makes every copy of a codec. */
function shareEncode(a: CopyQueueFile, b: CopyQueueFile): boolean {
  return (
    (a.state.case === undefined || a.state.case === 'encoding') &&
    a.state.case === b.state.case &&
    a.kind !== CopyKind.UNSPECIFIED &&
    HEVC_KINDS.includes(a.kind) === HEVC_KINDS.includes(b.kind)
  )
}

/** The files by row: copies share one until their encode ends, since they are always equally far. */
function fileRows(files: CopyQueueFile[]): CopyQueueFile[][] {
  const rows: CopyQueueFile[][] = []
  for (const file of files) {
    const last = rows.at(-1)
    if (last && shareEncode(last[0]!, file)) last.push(file)
    else rows.push([file])
  }
  return rows
}

/** One file of a title, or the copies one encode makes: how far they are through encode and save. */
function CopyFileRow({
  title,
  step,
  files,
}: {
  title: string
  step: CopyQueueStep
  files: CopyQueueFile[]
}) {
  const name = files
    .map(({ kind }) =>
      kind === CopyKind.UNSPECIFIED ? 'Original' : COPY_KIND_LABELS[kind],
    )
    .join(', ')
  const { label, percent, detail, bar } = fileProgress(files[0]!, step)
  return (
    <li aria-label={name} className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-muted-foreground lv-num">
        <span>
          <span className="font-medium text-foreground">{name}</span>
          {' · '}
          {label}
        </span>
        <PercentDetail percent={percent} detail={detail} />
      </div>
      {bar ? (
        <Progress value={percent} aria-label={`${title} ${name} progress`} />
      ) : null}
    </li>
  )
}

function PercentDetail({
  percent,
  detail,
}: {
  percent: number | null
  detail: string | null
}) {
  if (percent === null) return null
  return (
    <span className="shrink-0">
      <span className="font-semibold text-foreground">
        {Math.round(percent)}%
      </span>
      {detail ? ` · ${detail}` : null}
    </span>
  )
}

function CopyQueueItem({
  row,
  onOpenTimeline,
  onCancel,
}: {
  row: CopyQueueRow
  onOpenTimeline: (job: DownloadJob) => void
  onCancel: (job: DownloadJob) => void
}) {
  const { entry } = row
  const job = row.job?.job
  const title = entry.displayTitle
  const started =
    entry.step === CopyQueueStep.SAVING ||
    entry.files.some(({ state }) => state.case !== undefined)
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
      {started ? (
        <ul aria-label={`Files of ${title}`} className="flex flex-col gap-2">
          {fileRows(entry.files).map((files) => (
            <CopyFileRow
              key={files[0]!.kind}
              title={title}
              step={entry.step}
              files={files}
            />
          ))}
        </ul>
      ) : (
        <TruncatedText className="text-xs text-muted-foreground">
          {entry.files.map(({ kind }) => COPY_KIND_LABELS[kind]).join(', ')}
        </TruncatedText>
      )}
    </li>
  )
}
