import { create } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import {
  App,
  GetViewerResponseSchema,
  ListHouseholdsResponseSchema,
  ListWorkersResponseSchema,
  Role,
  RunWorkerResponseSchema,
  WorkerRunSchema,
  WorkerRunStatus,
  WorkerSchema,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { MAX_STORAGE_CAP_BYTES } from '@lumavault/ui/lib/format-bytes'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { portalConfig } from '#/config'
import { renderPortal } from '#test/support/render-portal'
import { afterEach, describe, expect, it, vi } from 'vitest'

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

const initialDevTools = portalConfig.devTools

afterEach(() => {
  portalConfig.devTools = initialDevTools
})

describe('Super-Admin workers route (/admin/workers)', () => {
  it('redirects away when devTools is off and never calls listWorkers', async () => {
    portalConfig.devTools = false
    const listWorkers = vi.fn()
    const { router } = renderPortal({
      initialPath: '/admin/workers',
      iamHandlers: {
        getViewer: () => superAdminViewer(),
        listHouseholds: () =>
          create(ListHouseholdsResponseSchema, { households: [] }),
        listWorkers,
      },
    })

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/admin/households')
    })
    expect(listWorkers).not.toHaveBeenCalled()
  })

  it('blocks non-Super-Admins from opening /admin/workers', async () => {
    portalConfig.devTools = true
    const listWorkers = vi.fn()
    renderPortal({
      initialPath: '/admin/workers',
      iamHandlers: { listWorkers },
    })

    expect(
      await screen.findByText('Super-Admin access required'),
    ).toBeInTheDocument()
    expect(listWorkers).not.toHaveBeenCalled()
  })

  it('lists workers, runs a worker on demand, and requires confirmation to ignore grace period', async () => {
    portalConfig.devTools = true
    let workers = [
      create(WorkerSchema, {
        id: 'storage-gc',
        name: 'Storage chunk GC',
        description: 'Deletes unreferenced chunks.',
        schedule: 'Every 1 hour (24h grace period)',
        supportsIgnoreGracePeriod: true,
        running: false,
      }),
      create(WorkerSchema, {
        id: 'iam-reservation-sweeper',
        name: 'Upload reservation sweeper',
        description: 'Expires abandoned upload reservations.',
        schedule: 'Every 15 minutes',
        supportsIgnoreGracePeriod: false,
        running: false,
      }),
    ]

    const runCalls: Array<{ workerId: string; ignoreGracePeriod: boolean }> = []

    renderPortal({
      initialPath: '/admin/workers',
      iamHandlers: {
        getViewer: () => superAdminViewer(),
        listWorkers: () => create(ListWorkersResponseSchema, { workers }),
        runWorker: (req) => {
          runCalls.push({
            workerId: req.workerId,
            ignoreGracePeriod: req.ignoreGracePeriod,
          })
          const summary =
            req.workerId === 'storage-gc'
              ? req.ignoreGracePeriod
                ? 'Deleted 2 unreferenced files (grace period ignored)'
                : 'No unreferenced files deleted'
              : 'Expired 1 reservation'
          const now = new Date('2026-12-01T20:00:00Z')
          const run = create(WorkerRunSchema, {
            status: WorkerRunStatus.SUCCEEDED,
            summary,
            startedAt: timestampFromDate(now),
            finishedAt: timestampFromDate(now),
            durationMs: 42n,
          })
          workers = workers.map((w) =>
            w.id === req.workerId
              ? create(WorkerSchema, {
                  id: w.id,
                  name: w.name,
                  description: w.description,
                  schedule: w.schedule,
                  supportsIgnoreGracePeriod: w.supportsIgnoreGracePeriod,
                  running: w.running,
                  lastRun: run,
                })
              : w,
          )
          const updated = workers.find((w) => w.id === req.workerId)!
          return create(RunWorkerResponseSchema, { worker: updated, run })
        },
      },
    })

    expect(await screen.findByText('Storage chunk GC')).toBeInTheDocument()
    expect(screen.getByText('Upload reservation sweeper')).toBeInTheDocument()

    // Running a regular worker executes immediately without confirmation.
    const runButtons = screen.getAllByRole('button', { name: 'Run now' })
    fireEvent.click(runButtons[1]!)

    expect(await screen.findByText('Expired 1 reservation')).toBeInTheDocument()
    expect(runCalls).toEqual([
      { workerId: 'iam-reservation-sweeper', ignoreGracePeriod: false },
    ])

    // Toggling ignore grace period on Chunk GC requires confirming the warning dialog.
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Ignore 24-hour grace period' }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Run (ignore grace)' }))

    expect(
      await screen.findByText('Run Storage chunk GC without grace period?'),
    ).toBeInTheDocument()
    expect(runCalls).toHaveLength(1)

    fireEvent.click(
      screen.getByRole('button', { name: 'Run and ignore grace' }),
    )

    expect(
      await screen.findByText(
        'Deleted 2 unreferenced files (grace period ignored)',
      ),
    ).toBeInTheDocument()
    expect(runCalls).toEqual([
      { workerId: 'iam-reservation-sweeper', ignoreGracePeriod: false },
      { workerId: 'storage-gc', ignoreGracePeriod: true },
    ])
  })
})
