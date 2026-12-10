import * as React from 'react'
import {
  IamService,
  type Worker,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useMutation, useQuery } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import { ApproveSweepDialog } from '#/components/admin/workers/approve-sweep-dialog'
import { WorkerCard } from '#/components/admin/workers/worker-card'
import { rpcErrorMessage } from '#/lib/format'
import { RefreshCwIcon, WrenchIcon } from 'lucide-react'
import { toast } from 'sonner'

function AdminWorkersPage() {
  const workersQuery = useQuery(IamService.method.listWorkers)
  const workers = workersQuery.data?.workers ?? []
  const hasGc = workers.some((w) => w.supportsAllowLargeSweep)
  const sweepQuery = useQuery(
    IamService.method.getLastGarbageCollection,
    undefined,
    { enabled: hasGc },
  )
  const runWorker = useMutation(IamService.method.runWorker)
  // A mutation, not a query: the preview walks every chunk, so it runs only when asked.
  const previewGc = useMutation(IamService.method.previewGarbageCollection)

  const [pendingIds, setPendingIds] = React.useState<Set<string>>(
    () => new Set(),
  )
  const [confirmForceWorker, setConfirmForceWorker] =
    React.useState<Worker | null>(null)
  const [approveWorker, setApproveWorker] = React.useState<Worker | null>(null)

  async function executeWorker(
    workerId: string,
    options: { ignoreGracePeriod?: boolean; allowLargeSweep?: boolean } = {},
  ) {
    setPendingIds((prev) => new Set(prev).add(workerId))
    try {
      const res = await runWorker.mutateAsync({ workerId, ...options })
      const label = res.worker?.name ?? workerId
      const summary = res.run?.summary || 'Completed.'
      toast.success(`${label}: ${summary}`)
    } catch (err) {
      toast.error(rpcErrorMessage(err, 'Could not run worker.'))
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev)
        next.delete(workerId)
        return next
      })
      void workersQuery.refetch()
      if (hasGc) void sweepQuery.refetch()
    }
  }

  async function handleConfirmForceRun() {
    if (!confirmForceWorker) return
    const target = confirmForceWorker
    setConfirmForceWorker(null)
    await executeWorker(target.id, { ignoreGracePeriod: true })
  }

  function requestApprove(worker: Worker) {
    setApproveWorker(worker)
    previewGc.mutate({})
  }

  function closeApprove() {
    setApproveWorker(null)
    previewGc.reset()
  }

  function runFromApproveDialog(allowLargeSweep: boolean) {
    if (!approveWorker) return
    const target = approveWorker
    closeApprove()
    void executeWorker(target.id, { allowLargeSweep })
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Workers"
        description="Trigger background maintenance workers on demand."
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={workersQuery.isFetching}
            onClick={() => {
              void workersQuery.refetch()
              if (hasGc) void sweepQuery.refetch()
            }}
          >
            <RefreshCwIcon data-icon="inline-start" />
            Refresh
          </Button>
        }
      />

      {workersQuery.isPending ? (
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : workersQuery.error ? (
        <StatusAlert
          variant="destructive"
          description={rpcErrorMessage(
            workersQuery.error,
            'Could not load workers.',
          )}
        />
      ) : workers.length === 0 ? (
        <EmptyState
          icon={<WrenchIcon />}
          title="No workers registered"
          description="No background workers are registered with this API server."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {workers.map((worker) => (
            <WorkerCard
              key={worker.id}
              worker={worker}
              isPending={pendingIds.has(worker.id)}
              onRun={(id, ignoreGracePeriod) =>
                void executeWorker(id, { ignoreGracePeriod })
              }
              onRequestForceRun={setConfirmForceWorker}
              onRequestApprove={requestApprove}
              lastSweep={
                worker.supportsAllowLargeSweep
                  ? {
                      sweep: sweepQuery.data?.lastSweep,
                      isPending: sweepQuery.isPending,
                      error: sweepQuery.error,
                    }
                  : undefined
              }
            />
          ))}
        </div>
      )}

      <ConfirmDialog
        open={confirmForceWorker !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmForceWorker(null)
        }}
        title={
          confirmForceWorker
            ? `Run ${confirmForceWorker.name} with a 1-hour grace period?`
            : 'Use minimum grace period?'
        }
        description="This deletes every unreferenced chunk older than 1 hour, including chunks of media deleted in the last day, which cannot be recovered afterwards. Uploads in progress are not affected."
        confirmLabel="Run with 1h grace"
        confirmVariant="destructive"
        isPending={
          confirmForceWorker !== null && pendingIds.has(confirmForceWorker.id)
        }
        onConfirm={() => void handleConfirmForceRun()}
      />

      <ApproveSweepDialog
        open={approveWorker !== null}
        onOpenChange={(open) => {
          if (!open) closeApprove()
        }}
        preview={previewGc.data}
        isPreviewPending={previewGc.isPending}
        previewError={previewGc.error}
        onApprove={() => runFromApproveDialog(true)}
        onRun={() => runFromApproveDialog(false)}
      />
    </div>
  )
}

export const Route = createFileRoute('/_portal/admin/workers')({
  component: AdminWorkersPage,
})
