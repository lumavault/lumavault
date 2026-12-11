import * as React from 'react'
import {
  GarbageCollectionRefusal,
  WorkerRunStatus,
  WorkerRunTrigger,
  type Worker,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { Checkbox } from '@lumavault/ui/components/ui/checkbox'
import { LoadingButton } from '@lumavault/ui/components/ui/custom/loading-button'
import { Label } from '@lumavault/ui/components/ui/label'
import { cn } from '@lumavault/ui/lib/utils'
import { ShortcutRegistration } from '@lumavault/ui/shortcuts'
import { formatRelativeTime } from '#/components/admin/format'
import {
  GcSweepSummary,
  type LastSweepState,
} from '#/components/admin/workers/gc-sweep-summary'
import { formatDateTime, formatDurationMs } from '#/lib/format'
import { ClockIcon, PlayIcon, ShieldCheckIcon, TimerIcon } from 'lucide-react'

type WorkerState = 'running' | 'idle' | 'failed' | 'succeeded'

const STATE_LABELS: Record<WorkerState, string> = {
  running: 'Running',
  idle: 'Not run yet',
  failed: 'Failed',
  succeeded: 'Succeeded',
}

const DOT_CLASSES: Record<WorkerState, string> = {
  running: 'bg-primary',
  idle: 'bg-muted-foreground/50',
  failed: 'bg-destructive',
  succeeded: 'bg-emerald-500',
}

const CARD_CLASSES: Record<WorkerState, string> = {
  running: 'ring-primary/40 shadow-[0_0_0_4px_var(--glow)]',
  idle: '',
  failed: 'ring-destructive/30',
  succeeded: '',
}

function workerState(worker: Worker, isRunning: boolean): WorkerState {
  if (isRunning) return 'running'
  if (!worker.lastRun) return 'idle'
  return worker.lastRun.status === WorkerRunStatus.FAILED
    ? 'failed'
    : 'succeeded'
}

function StatusDot({ state }: { state: WorkerState }) {
  return (
    <span aria-hidden="true" className="relative flex size-1.5">
      {state === 'running' ? (
        <span className="absolute inline-flex size-full rounded-full bg-primary opacity-70 motion-safe:animate-ping" />
      ) : null}
      <span
        className={cn(
          'relative inline-flex size-1.5 rounded-full',
          DOT_CLASSES[state],
        )}
      />
    </span>
  )
}

function WorkerStatusBadge({
  state,
  consecutiveFailures,
}: {
  state: WorkerState
  consecutiveFailures: number
}) {
  return (
    <Badge
      variant={state === 'failed' ? 'destructive' : 'outline'}
      className="gap-1.5"
    >
      <StatusDot state={state} />
      {state === 'failed' && consecutiveFailures > 1
        ? `Failed ${consecutiveFailures} times in a row`
        : STATE_LABELS[state]}
    </Badge>
  )
}

interface WorkerCardProps {
  worker: Worker
  isPending: boolean
  onRun: (workerId: string, ignoreGracePeriod: boolean) => void
  onRequestForceRun: (worker: Worker) => void
  onRequestApprove: (worker: Worker) => void
  // Set only for a worker that supports allow_large_sweep.
  lastSweep?: LastSweepState
}

export function WorkerCard({
  worker,
  isPending,
  onRun,
  onRequestForceRun,
  onRequestApprove,
  lastSweep,
}: WorkerCardProps) {
  const [ignoreGrace, setIgnoreGrace] = React.useState(false)
  const [wasRunning, setWasRunning] = React.useState(false)
  const checkboxId = `ignore-grace-${worker.id}`
  const isRunning = isPending || worker.running
  const state = workerState(worker, isRunning)
  const approveOffered =
    lastSweep?.sweep?.refusal === GarbageCollectionRefusal.TOO_LARGE

  // A forced run is a one-off, so the box clears once the run finishes.
  if (wasRunning !== isRunning) {
    setWasRunning(isRunning)
    if (!isRunning) setIgnoreGrace(false)
  }
  // RunWorker rejects the minimum grace period together with an approval, so drop any
  // earlier tick rather than letting it come back once the approved sweep lands.
  if (approveOffered && ignoreGrace) setIgnoreGrace(false)

  function handleRunClick() {
    if (worker.supportsIgnoreGracePeriod && ignoreGrace) {
      onRequestForceRun(worker)
      return
    }
    onRun(worker.id, false)
  }

  const lastRun = worker.lastRun
  const failed = lastRun?.status === WorkerRunStatus.FAILED

  return (
    <Card
      data-state={state}
      className={cn('flex flex-col transition-shadow', CARD_CLASSES[state])}
    >
      <ShortcutRegistration
        id={`admin.workers.run.${worker.id}`}
        label={`Run ${worker.name}`}
        group="Actions"
        icon={PlayIcon}
        keywords={['worker', 'job']}
        enabled={!isRunning}
        run={() => onRun(worker.id, false)}
      />
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <CardTitle>{worker.name}</CardTitle>
          <WorkerStatusBadge
            state={state}
            consecutiveFailures={worker.consecutiveFailures}
          />
        </div>
        <CardDescription>{worker.description}</CardDescription>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col gap-4">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <ClockIcon className="size-3.5 shrink-0" />
          <span>Schedule: {worker.schedule}</span>
        </div>

        {lastSweep ? <GcSweepSummary state={lastSweep} /> : null}

        {lastRun ? (
          <div
            className={cn(
              'rounded-md border bg-muted/40 p-3 text-sm',
              failed && 'border-destructive/30 bg-destructive/5',
            )}
          >
            <p className="font-medium break-words">{lastRun.summary}</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {lastRun.finishedAt ? (
                <span>
                  {lastRun.trigger === WorkerRunTrigger.SCHEDULED
                    ? 'Scheduled run'
                    : 'Manual run'}{' '}
                  finished {formatRelativeTime(lastRun.finishedAt)}
                  <span aria-hidden="true"> · </span>
                  <time
                    className="lv-num"
                    dateTime={new Date(
                      Number(lastRun.finishedAt.seconds) * 1000,
                    ).toISOString()}
                  >
                    {formatDateTime(lastRun.finishedAt)}
                  </time>
                </span>
              ) : null}
              <span className="lv-num inline-flex items-center gap-1">
                <TimerIcon aria-hidden="true" className="size-3" />
                {formatDurationMs(lastRun.durationMs)}
              </span>
            </div>
            {failed ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {worker.lastSuccessAt
                  ? `Last success ${formatDateTime(worker.lastSuccessAt)}`
                  : 'No successful run in the kept history'}
              </p>
            ) : null}
          </div>
        ) : null}

        {worker.supportsIgnoreGracePeriod ? (
          <div className="flex items-start gap-2.5 rounded-md border p-3 transition-colors has-data-checked:border-destructive/40 has-data-checked:bg-destructive/5">
            <Checkbox
              id={checkboxId}
              checked={ignoreGrace}
              disabled={isRunning || approveOffered}
              onCheckedChange={(checked) => setIgnoreGrace(checked === true)}
              className="mt-0.5"
            />
            <div className="grid gap-1">
              <Label htmlFor={checkboxId} className="cursor-pointer text-sm">
                Use 1-hour minimum grace period
              </Label>
              <p className="text-xs text-muted-foreground">
                Deletes unreferenced chunks older than 1 hour instead of 24
                hours. Uploads in progress stay safe.
              </p>
              {approveOffered ? (
                <p className="text-xs text-muted-foreground">
                  Not available while a large sweep waits for approval.
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </CardContent>

      <CardFooter className="justify-end gap-2 border-t pt-4">
        {approveOffered ? (
          <LoadingButton
            type="button"
            variant="destructive"
            disabled={isRunning}
            icon={<ShieldCheckIcon data-icon="inline-start" />}
            onClick={() => onRequestApprove(worker)}
          >
            Approve sweep
          </LoadingButton>
        ) : null}
        <LoadingButton
          type="button"
          variant={ignoreGrace ? 'destructive' : 'default'}
          loading={isRunning}
          icon={<PlayIcon data-icon="inline-start" />}
          onClick={handleRunClick}
        >
          {ignoreGrace ? 'Run (1h grace)' : 'Run now'}
        </LoadingButton>
      </CardFooter>
    </Card>
  )
}
