import * as React from 'react'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import {
  AuditAction,
  IamService,
  WorkerRunStatus,
  type AuditEvent,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { useCursorPagination } from '@lumavault/ui/components/ui/custom/cursor-pagination'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { Tabs, TabsList, TabsTrigger } from '@lumavault/ui/components/ui/tabs'
import { useQuery } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import {
  ANY,
  type AuditFilterValues,
  type WorkerRunFilterValues,
} from '#/components/admin/activity/activity-filters'
import { AuditEventsPanel } from '#/components/admin/activity/audit-events-panel'
import { WorkerRunsPanel } from '#/components/admin/activity/worker-runs-panel'

const PAGE_SIZE = 50
// The largest page ListHouseholds serves, enough for every household on a home server.
const HOUSEHOLD_OPTIONS_PAGE_SIZE = 200

type ActivityTab = 'audit' | 'workers'

const NO_AUDIT_FILTERS: AuditFilterValues = {
  query: '',
  householdId: ANY,
  action: ANY,
  since: '',
  until: '',
}

const NO_WORKER_RUN_FILTERS: WorkerRunFilterValues = {
  query: '',
  workerId: ANY,
  status: ANY,
  since: '',
  until: '',
}

const STATUS_OPTIONS = [
  { value: String(WorkerRunStatus.FAILED), label: 'Failed' },
  { value: String(WorkerRunStatus.SUCCEEDED), label: 'Succeeded' },
]

/** A datetime-local input value as a wire timestamp. Unset when empty. */
function timestampOf(local: string) {
  return local ? timestampFromDate(new Date(local)) : undefined
}

function AdminActivityPage() {
  const [tab, setTab] = React.useState<ActivityTab>('audit')
  const [auditFilters, setAuditFilters] = React.useState(NO_AUDIT_FILTERS)
  const [runFilters, setRunFilters] = React.useState(NO_WORKER_RUN_FILTERS)
  const [activeEvent, setActiveEvent] = React.useState<AuditEvent>()
  const auditPagination = useCursorPagination()
  const runPagination = useCursorPagination()

  const auditQuery = useQuery(
    IamService.method.listAuditEvents,
    {
      query: auditFilters.query,
      householdId:
        auditFilters.householdId === ANY ? '' : auditFilters.householdId,
      action:
        auditFilters.action === ANY
          ? AuditAction.UNSPECIFIED
          : (Number(auditFilters.action) as AuditAction),
      since: timestampOf(auditFilters.since),
      until: timestampOf(auditFilters.until),
      pageSize: PAGE_SIZE,
      pageToken: auditPagination.pageToken,
    },
    // Keeps the table, and its search box, mounted while the next search loads.
    { enabled: tab === 'audit', placeholderData: (previous) => previous },
  )

  const runsQuery = useQuery(
    IamService.method.listWorkerRuns,
    {
      query: runFilters.query,
      workerId: runFilters.workerId === ANY ? '' : runFilters.workerId,
      status:
        runFilters.status === ANY
          ? WorkerRunStatus.UNSPECIFIED
          : (Number(runFilters.status) as WorkerRunStatus),
      since: timestampOf(runFilters.since),
      until: timestampOf(runFilters.until),
      pageSize: PAGE_SIZE,
      pageToken: runPagination.pageToken,
    },
    { enabled: tab === 'workers', placeholderData: (previous) => previous },
  )

  const householdsQuery = useQuery(
    IamService.method.listHouseholds,
    { pageSize: HOUSEHOLD_OPTIONS_PAGE_SIZE },
    { enabled: tab === 'audit' },
  )
  const workersQuery = useQuery(
    IamService.method.listWorkers,
    {},
    { enabled: tab === 'workers' },
  )

  const households = React.useMemo(
    () =>
      (householdsQuery.data?.households ?? []).flatMap((h) =>
        h.household ? [{ value: h.household.id, label: h.household.name }] : [],
      ),
    [householdsQuery.data],
  )
  const workerNames = React.useMemo(
    () =>
      new Map((workersQuery.data?.workers ?? []).map((w) => [w.id, w.name])),
    [workersQuery.data],
  )

  // A new filter or page starts from its first row, so the details card never shows a hidden row.
  function changeAuditFilters(filters: AuditFilterValues) {
    setAuditFilters(filters)
    setActiveEvent(undefined)
    auditPagination.reset()
  }

  function changeRunFilters(filters: WorkerRunFilterValues) {
    setRunFilters(filters)
    runPagination.reset()
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Activity"
        description="Audited actions and background worker runs on this server, newest first."
      />

      <Tabs value={tab} onValueChange={(value) => setTab(value as ActivityTab)}>
        <TabsList>
          <TabsTrigger value="audit">Audit trail</TabsTrigger>
          <TabsTrigger value="workers">Worker runs</TabsTrigger>
        </TabsList>
      </Tabs>

      {tab === 'audit' ? (
        <AuditEventsPanel
          filters={auditFilters}
          onFiltersChange={changeAuditFilters}
          households={households}
          events={auditQuery.data?.events ?? []}
          isPending={auditQuery.isPending}
          error={auditQuery.error}
          pagination={{
            hasPrevious: auditPagination.hasPrevious,
            nextPageToken: auditQuery.data?.nextPageToken ?? '',
            onPrevious: () => {
              setActiveEvent(undefined)
              auditPagination.goPrevious()
            },
            onNext: (token) => {
              setActiveEvent(undefined)
              auditPagination.goNext(token)
            },
          }}
          activeEvent={activeEvent}
          onActiveEventChange={setActiveEvent}
        />
      ) : (
        <WorkerRunsPanel
          filters={runFilters}
          onFiltersChange={changeRunFilters}
          workerNames={workerNames}
          statuses={STATUS_OPTIONS}
          runs={runsQuery.data?.runs ?? []}
          isPending={runsQuery.isPending}
          error={runsQuery.error}
          pagination={{
            hasPrevious: runPagination.hasPrevious,
            nextPageToken: runsQuery.data?.nextPageToken ?? '',
            onPrevious: runPagination.goPrevious,
            onNext: runPagination.goNext,
          }}
        />
      )}
    </div>
  )
}

export const Route = createFileRoute('/_portal/admin/activity')({
  component: AdminActivityPage,
})
