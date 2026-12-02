import * as React from 'react'
import {
  IamService,
  type Worker,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useMutation, useQuery } from '@lumavault/ui/rpc'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { WorkerCard } from '#/components/admin/workers/worker-card'
import { portalConfig } from '#/config'
import { rpcErrorMessage } from '#/lib/format'
import { RefreshCwIcon, WrenchIcon } from 'lucide-react'
import { toast } from 'sonner'

function AdminWorkersPage() {
  const workersQuery = useQuery(IamService.method.listWorkers)
  const runWorker = useMutation(IamService.method.runWorker)

  const [pendingIds, setPendingIds] = React.useState<Set<string>>(
    () => new Set(),
  )
  const [confirmForceWorker, setConfirmForceWorker] =
    React.useState<Worker | null>(null)

  async function executeWorker(workerId: string, ignoreGracePeriod: boolean) {
    setPendingIds((prev) => new Set(prev).add(workerId))
    try {
      const res = await runWorker.mutateAsync({
        workerId,
        ignoreGracePeriod,
      })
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
    }
  }

  async function handleConfirmForceRun() {
    if (!confirmForceWorker) return
    const target = confirmForceWorker
    setConfirmForceWorker(null)
    await executeWorker(target.id, true)
  }

  const workers = workersQuery.data?.workers ?? []

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Workers"
        description="Trigger background maintenance workers on demand. Available in development only."
        actions={
          <div className="flex items-center gap-2">
            <Badge variant="outline">Dev only</Badge>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={workersQuery.isFetching}
              onClick={() => void workersQuery.refetch()}
            >
              <RefreshCwIcon data-icon="inline-start" />
              Refresh
            </Button>
          </div>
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
              onRun={(id, ignoreGrace) => void executeWorker(id, ignoreGrace)}
              onRequestForceRun={setConfirmForceWorker}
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
            ? `Run ${confirmForceWorker.name} without grace period?`
            : 'Ignore grace period?'
        }
        description="This deletes every unreferenced chunk on disk immediately, including chunks from uploads that have not finished committing yet. Only continue when no uploads are in progress."
        confirmLabel="Run and ignore grace"
        confirmVariant="destructive"
        isPending={
          confirmForceWorker !== null && pendingIds.has(confirmForceWorker.id)
        }
        onConfirm={() => void handleConfirmForceRun()}
      />
    </div>
  )
}

export const Route = createFileRoute('/_portal/admin/workers')({
  beforeLoad: () => {
    if (!portalConfig.devTools) {
      throw redirect({ to: '/admin/households', replace: true })
    }
  },
  component: AdminWorkersPage,
})
