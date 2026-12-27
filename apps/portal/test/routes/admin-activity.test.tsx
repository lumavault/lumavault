import { create } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  App,
  AuditAction,
  AuditEventSchema,
  GetViewerResponseSchema,
  ListAuditEventsResponseSchema,
  ListHouseholdsResponseSchema,
  ListWorkerRunsResponseSchema,
  ListWorkersResponseSchema,
  Role,
  WorkerRunStatus,
  WorkerRunTrigger,
  type ListAuditEventsRequest,
  type ListWorkerRunsRequest,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { MAX_STORAGE_CAP_BYTES } from '@lumavault/ui/lib/format-bytes'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { describe, expect, it, vi } from 'vitest'

function superAdminViewer() {
  return create(GetViewerResponseSchema, {
    user: {
      id: 'admin-1',
      name: 'Server Owner',
      email: 'admin@example.com',
      isSuperAdmin: true,
    },
    household: {
      id: 'house-admin',
      name: 'Owner Home',
      ownerUserId: 'admin-1',
      allowance: {
        storageCapBytes: MAX_STORAGE_CAP_BYTES,
        enabledApps: [App.PHOTOS, App.CINEMA, App.ARCADE],
        memberLimit: 4,
      },
    },
    role: Role.OWNER,
    usage: {
      usedBytes: 0n,
      reservedBytes: 0n,
      remainingBytes: MAX_STORAGE_CAP_BYTES,
    },
  })
}

const at = timestampFromDate(new Date('2026-12-08T03:00:00Z'))

const allowanceChange = create(AuditEventSchema, {
  id: 'evt-1',
  createdAt: at,
  action: AuditAction.HOUSEHOLD_ALLOWANCE_UPDATE,
  actorUserId: 'admin-1',
  actorEmail: 'admin@example.com',
  householdId: 'house-smith',
  householdName: 'Smiths',
  targetType: 'household',
  targetId: 'house-smith',
  before: { memberLimit: 4, enabledApps: ['photos'] },
  after: { memberLimit: 2, enabledApps: ['photos'] },
  ip: '192.168.1.20',
  userAgent: 'Firefox',
})

describe('Super-Admin activity route (/admin/activity)', () => {
  it('blocks non-Super-Admins from opening /admin/activity', async () => {
    const listAuditEvents = vi.fn()
    const listWorkerRuns = vi.fn()
    renderPortal({
      initialPath: '/admin/activity',
      iamHandlers: { listAuditEvents, listWorkerRuns },
    })

    expect(
      await screen.findByText('Super-Admin access required'),
    ).toBeInTheDocument()
    expect(listAuditEvents).not.toHaveBeenCalled()
    expect(listWorkerRuns).not.toHaveBeenCalled()
  })

  it('lists a recent audited action with its before and after values, and filters by time', async () => {
    const requests: ListAuditEventsRequest[] = []
    renderPortal({
      initialPath: '/admin/activity',
      iamHandlers: {
        getViewer: () => superAdminViewer(),
        listHouseholds: () => create(ListHouseholdsResponseSchema, {}),
        listAuditEvents: (req) => {
          requests.push(req)
          return create(ListAuditEventsResponseSchema, {
            events: [allowanceChange],
          })
        },
      },
    })

    expect(
      await screen.findAllByText('Household allowance changed'),
    ).not.toHaveLength(0)
    expect(screen.getAllByText('Smiths')).not.toHaveLength(0)

    // The first row opens in the details card, with the changed field marked.
    const diff = screen.getByRole('table', { name: 'Changed values' })
    const memberRow = within(diff).getByText('Member limit').closest('tr')!
    expect(memberRow).toHaveAttribute('data-changed', 'true')
    expect(within(memberRow).getByText('4')).toBeInTheDocument()
    expect(within(memberRow).getByText('2')).toBeInTheDocument()
    const appsRow = within(diff).getByText('Enabled apps').closest('tr')!
    expect(appsRow).not.toHaveAttribute('data-changed')
    expect(screen.getByText('192.168.1.20')).toBeInTheDocument()
    expect(screen.getByText('Firefox')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('From'), {
      target: { value: '2026-12-01T00:00' },
    })
    await waitFor(() =>
      expect(requests.at(-1)?.since).toEqual(
        timestampFromDate(new Date('2026-12-01T00:00')),
      ),
    )

    // Search goes to the server, which matches every page of the trail.
    fireEvent.change(screen.getByLabelText('Search actor or household'), {
      target: { value: 'smiths' },
    })
    await waitFor(() => expect(requests.at(-1)?.query).toBe('smiths'))
  })

  it('keeps the search box after a failed search, so the search can be cleared', async () => {
    renderPortal({
      initialPath: '/admin/activity',
      iamHandlers: {
        getViewer: () => superAdminViewer(),
        listHouseholds: () => create(ListHouseholdsResponseSchema, {}),
        listAuditEvents: (req) => {
          if (req.query === 'boom') {
            throw new ConnectError('audit store down', Code.Unavailable)
          }
          return create(ListAuditEventsResponseSchema, {
            events: [allowanceChange],
          })
        },
      },
    })

    expect(
      await screen.findAllByText('Household allowance changed'),
    ).not.toHaveLength(0)
    fireEvent.change(screen.getByLabelText('Search actor or household'), {
      target: { value: 'boom' },
    })
    expect(await screen.findByText(/audit store down/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(
      await screen.findAllByText('Household allowance changed'),
    ).not.toHaveLength(0)
  })

  it('lists a failed worker run on the worker runs tab, and searches runs on the server', async () => {
    const runRequests: ListWorkerRunsRequest[] = []
    renderPortal({
      initialPath: '/admin/activity',
      iamHandlers: {
        getViewer: () => superAdminViewer(),
        listHouseholds: () => create(ListHouseholdsResponseSchema, {}),
        listAuditEvents: () => create(ListAuditEventsResponseSchema, {}),
        listWorkers: () =>
          create(ListWorkersResponseSchema, {
            workers: [{ id: 'nightly', name: 'Nightly cleanup' }],
          }),
        listWorkerRuns: (req) => {
          runRequests.push(req)
          return create(ListWorkerRunsResponseSchema, {
            runs: [
              {
                id: 'run-1',
                workerId: 'nightly',
                run: {
                  status: WorkerRunStatus.FAILED,
                  trigger: WorkerRunTrigger.SCHEDULED,
                  summary: 'disk quota exceeded',
                  startedAt: at,
                  finishedAt: at,
                  durationMs: 12n,
                },
              },
            ],
          })
        },
      },
    })

    fireEvent.click(await screen.findByRole('tab', { name: 'Worker runs' }))

    expect(await screen.findByText('disk quota exceeded')).toBeInTheDocument()
    expect(screen.getByText('Nightly cleanup')).toBeInTheDocument()
    expect(screen.getByText('Failed')).toBeInTheDocument()
    expect(screen.getByText('Schedule')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Search worker or result'), {
      target: { value: 'quota' },
    })
    await waitFor(() => expect(runRequests.at(-1)?.query).toBe('quota'))
  })
})
