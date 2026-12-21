import type { AuditEvent } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import type { CursorPaginationProps } from '@lumavault/ui/components/ui/custom/cursor-pagination'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { DataTable } from '@lumavault/ui/data-table'
import {
  AuditFilters,
  type AuditFilterValues,
} from '#/components/admin/activity/activity-filters'
import { AuditEventDetails } from '#/components/admin/activity/audit-event-details'
import { auditEventsColumns } from '#/components/admin/activity/audit-events-columns'
import { rpcErrorMessage } from '#/lib/format'
import { ScrollTextIcon } from 'lucide-react'

export function AuditEventsPanel({
  filters,
  onFiltersChange,
  households,
  events,
  isPending,
  error,
  pagination,
  activeEvent,
  onActiveEventChange,
}: {
  filters: AuditFilterValues
  onFiltersChange: (filters: AuditFilterValues) => void
  households: readonly { value: string; label: string }[]
  events: AuditEvent[]
  isPending: boolean
  error: unknown
  pagination: CursorPaginationProps
  activeEvent: AuditEvent | undefined
  onActiveEventChange: (event: AuditEvent | undefined) => void
}) {
  return (
    <div className="flex flex-col gap-4">
      <AuditFilters
        value={filters}
        onChange={onFiltersChange}
        households={households}
      />
      {/* Loading and errors render inside the table, so its search box stays to clear a search. */}
      <DataTable
        columns={auditEventsColumns}
        data={error ? [] : events}
        getRowId={(row) => row.id}
        activeRowInformation={
          !error && events.length > 0
            ? {
                activeRow: activeEvent,
                setActiveRow: (updater) =>
                  onActiveEventChange(
                    typeof updater === 'function'
                      ? updater(activeEvent)
                      : updater,
                  ),
                activeRowCard: activeEvent ? (
                  <AuditEventDetails event={activeEvent} />
                ) : null,
              }
            : undefined
        }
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
                'Could not load the audit trail.',
              )}
            />
          ) : (
            <EmptyState
              icon={<ScrollTextIcon />}
              title="No matching activity"
              description="No audited actions match these filters."
            />
          )
        }
        serverSearch={{
          query: filters.query,
          onQueryChange: (query) => onFiltersChange({ ...filters, query }),
          placeholder: 'Search actor or household',
          shortcut: {
            id: 'admin.activity.audit.search',
            label: 'Search the audit trail',
          },
        }}
        cursorPagination={pagination}
      />
    </div>
  )
}
