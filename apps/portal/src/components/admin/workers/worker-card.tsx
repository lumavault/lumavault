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
import {
  GcSweepSummary,
  type LastSweepState,
} from '#/components/admin/workers/gc-sweep-summary'
import { formatDateTime, formatDurationMs } from '#/lib/format'
import { ClockIcon, PlayIcon, ShieldCheckIcon } from 'lucide-react'

function WorkerStatusBadge({
  worker,
  isRunning,
}: {
  worker: Worker
  isRunning: boolean
}) {
  if (isRunning) {
    return <Badge variant="secondary">Running</Badge>
  }
  if (!worker.lastRun) {
    return <Badge variant="outline">Not run yet</Badge>
  }
  if (worker.consecutiveFailures > 1) {
    return (
      <Badge variant="destructive">
        Failed {worker.consecutiveFailures} times in a row
      </Badge>
    )
  }
  if (worker.lastRun.status === WorkerRunStatus.FAILED) {
    return <Badge variant="destructive">Failed</Badge>
  }
  return <Badge variant="secondary">Succeeded</Badge>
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
  const checkboxId = `ignore-grace-${worker.id}`
  const isRunning = isPending || worker.running
  const failed = worker.lastRun?.status === WorkerRunStatus.FAILED
  const approveOffered =
    lastSweep?.sweep?.refusal === GarbageCollectionRefusal.TOO_LARGE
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

  return (
    <Card className="flex flex-col">
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <CardTitle>{worker.name}</CardTitle>
          <WorkerStatusBadge worker={worker} isRunning={isRunning} />
        </div>
        <CardDescription>{worker.description}</CardDescription>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col gap-4">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <ClockIcon className="size-3.5 shrink-0" />
          <span>Schedule: {worker.schedule}</span>
        </div>

        {lastSweep ? <GcSweepSummary state={lastSweep} /> : null}

        {worker.lastRun ? (
          <div
            className={
              failed
                ? 'rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm'
                : 'rounded-md border bg-muted/40 p-3 text-sm'
            }
          >
            <p className="font-medium break-words">{worker.lastRun.summary}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {worker.lastRun.trigger === WorkerRunTrigger.SCHEDULED
                ? 'Scheduled run'
                : 'Manual run'}{' '}
              finished {formatDateTime(worker.lastRun.finishedAt)} in{' '}
              {formatDurationMs(worker.lastRun.durationMs)}
            </p>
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
          <div className="flex items-start gap-2.5 rounded-md border border-dashed p-3">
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
