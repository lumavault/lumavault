import type { WorkerRunEntry } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import type { CursorPaginationProps } from '@lumavault/ui/components/ui/custom/cursor-pagination'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { DataTable } from '@lumavault/ui/data-table'
import {
  WorkerRunFilters,
  type WorkerRunFilterValues,
} from '#/components/admin/activity/activity-filters'
import { workerRunsColumns } from '#/components/admin/activity/worker-runs-columns'
import { rpcErrorMessage } from '#/lib/format'
import { WrenchIcon } from 'lucide-react'

export function WorkerRunsPanel({
  filters,
  onFiltersChange,
  workerNames,
  statuses,
  runs,
  isPending,
  error,
  pagination,
}: {
  filters: WorkerRunFilterValues
  onFiltersChange: (filters: WorkerRunFilterValues) => void
  workerNames: ReadonlyMap<string, string>
  statuses: readonly { value: string; label: string }[]
  runs: WorkerRunEntry[]
  isPending: boolean
  error: unknown
  pagination: CursorPaginationProps
}) {
  return (
    <div className="flex flex-col gap-4">
      <WorkerRunFilters
        value={filters}
        onChange={onFiltersChange}
        workers={[...workerNames].map(([value, label]) => ({ value, label }))}
        statuses={statuses}
      />
      {/* Loading and errors render inside the table, so its search box stays to clear a search. */}
      <DataTable
        columns={workerRunsColumns(workerNames)}
        data={error ? [] : runs}
        getRowId={(row) => row.id}
        emptyState={
          isPending ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : error ? (
            <StatusAlert
              variant="destructive"
              description={rpcErrorMessage(
                error,
                'Could not load worker runs.',
              )}
            />
          ) : (
            <EmptyState
              icon={<WrenchIcon />}
              title="No matching runs"
              description="No kept worker runs match these filters."
            />
          )
        }
        serverSearch={{
          query: filters.query,
          onQueryChange: (query) => onFiltersChange({ ...filters, query }),
          placeholder: 'Search worker or result',
          shortcut: {
            id: 'admin.activity.runs.search',
            label: 'Search worker runs',
          },
        }}
        cursorPagination={pagination}
      />
    </div>
  )
}
