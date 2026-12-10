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
  WorkerRunTrigger,
  WorkerSchema,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { MAX_STORAGE_CAP_BYTES } from '@lumavault/ui/lib/format-bytes'
import { fireEvent, screen, waitFor } from '@testing-library/react'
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

describe('Super-Admin workers route (/admin/workers)', () => {
  it('blocks non-Super-Admins from opening /admin/workers', async () => {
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

  it('lists workers, runs a worker on demand, and requires confirmation for the minimum grace period', async () => {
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
                ? 'Deleted 2 unreferenced files (minimum grace period)'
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

    // Choosing the minimum grace period on Chunk GC requires confirming the warning dialog.
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Use 1-hour minimum grace period' }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Run (1h grace)' }))

    expect(
      await screen.findByText(
        'Run Storage chunk GC with a 1-hour grace period?',
      ),
    ).toBeInTheDocument()
    expect(runCalls).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Run with 1h grace' }))

    expect(
      await screen.findByText(
        'Deleted 2 unreferenced files (minimum grace period)',
      ),
    ).toBeInTheDocument()
    expect(runCalls).toEqual([
      { workerId: 'iam-reservation-sweeper', ignoreGracePeriod: false },
      { workerId: 'storage-gc', ignoreGracePeriod: true },
    ])
  })

  it('shows a failing scheduled worker with its error and failure count', async () => {
    const failedAt = new Date('2026-12-08T03:00:00Z')
    // The API rebuilds this from saved run history, so it reads the same after a restart.
    const workers = [
      create(WorkerSchema, {
        id: 'cinema-sources-eviction',
        name: 'Cinema library eviction',
        description: 'Keeps the shared library under its cap.',
        schedule: 'Every 5 minutes',
        consecutiveFailures: 3,
        lastSuccessAt: timestampFromDate(new Date('2026-12-07T03:00:00Z')),
        lastRun: create(WorkerRunSchema, {
          status: WorkerRunStatus.FAILED,
          trigger: WorkerRunTrigger.SCHEDULED,
          summary: 'gateway unreachable',
          startedAt: timestampFromDate(failedAt),
          finishedAt: timestampFromDate(failedAt),
          durationMs: 12n,
        }),
      }),
      create(WorkerSchema, {
        id: 'iam-usage-drift',
        name: 'Household usage drift check',
        description: 'Logs drifted households.',
        schedule: 'Every 1 hour',
        consecutiveFailures: 1,
        lastRun: create(WorkerRunSchema, {
          status: WorkerRunStatus.FAILED,
          trigger: WorkerRunTrigger.MANUAL,
          summary: 'statement timeout',
          startedAt: timestampFromDate(failedAt),
          finishedAt: timestampFromDate(failedAt),
          durationMs: 5n,
        }),
      }),
    ]

    renderPortal({
      initialPath: '/admin/workers',
      iamHandlers: {
        getViewer: () => superAdminViewer(),
        listWorkers: () => create(ListWorkersResponseSchema, { workers }),
      },
    })

    expect(
      await screen.findByText('Failed 3 times in a row'),
    ).toBeInTheDocument()
    expect(screen.getByText('gateway unreachable')).toBeInTheDocument()
    expect(screen.getByText(/^Scheduled run finished/)).toBeInTheDocument()
    expect(screen.getByText(/^Last success/)).toBeInTheDocument()

    // A single failure keeps the plain badge.
    expect(screen.getByText('Failed')).toBeInTheDocument()
    expect(screen.getByText('statement timeout')).toBeInTheDocument()
    expect(screen.getByText(/^Manual run finished/)).toBeInTheDocument()
    expect(
      screen.getByText('No successful run in the kept history'),
    ).toBeInTheDocument()
  })
})
