import { create } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  App,
  GarbageCollectionRefusal,
  GarbageCollectionSweepSchema,
  GetLastGarbageCollectionResponseSchema,
  GetViewerResponseSchema,
  ListHouseholdsResponseSchema,
  ListWorkersResponseSchema,
  PreviewGarbageCollectionResponseSchema,
  Role,
  RunWorkerResponseSchema,
  WorkerRunSchema,
  WorkerRunStatus,
  WorkerRunTrigger,
  WorkerSchema,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { MAX_STORAGE_CAP_BYTES } from '@lumavault/ui/lib/format-bytes'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { formatDateTime } from '#/lib/format'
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
    // The exact finish time stays visible beside the relative one.
    expect(
      screen.getByText(formatDateTime(new Date('2026-12-01T20:00:00Z'))),
    ).toBeInTheDocument()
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

    // A forced run is one-off, so the grace override clears afterwards.
    await waitFor(() => {
      expect(
        screen.getByRole('checkbox', {
          name: 'Use 1-hour minimum grace period',
        }),
      ).not.toBeChecked()
    })
    expect(screen.getAllByRole('button', { name: 'Run now' })).toHaveLength(2)
  })

  it('refreshes the worker list with R', async () => {
    let listCalls = 0
    renderPortal({
      initialPath: '/admin/workers',
      iamHandlers: {
        getViewer: () => superAdminViewer(),
        listWorkers: () => {
          listCalls += 1
          return create(ListWorkersResponseSchema, {
            workers: [
              create(WorkerSchema, {
                id: 'iam-reservation-sweeper',
                name: 'Upload reservation sweeper',
                description: 'Expires abandoned upload reservations.',
                schedule: 'Every 15 minutes',
              }),
            ],
          })
        },
      },
    })

    expect(
      await screen.findByText('Upload reservation sweeper'),
    ).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled()
    })
    const callsBefore = listCalls
    fireEvent.keyDown(window, { key: 'r' })
    await waitFor(() => {
      expect(listCalls).toBeGreaterThan(callsBefore)
    })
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

  describe('storage-gc last sweep and large-sweep approval', () => {
    const sweptAt = new Date('2026-12-10T08:00:00Z')

    function gcWorker() {
      return create(WorkerSchema, {
        id: 'storage-gc',
        name: 'Storage chunk GC',
        description: 'Deletes unreferenced chunks.',
        schedule: 'Every 1 hour (24h grace period)',
        supportsIgnoreGracePeriod: true,
        supportsAllowLargeSweep: true,
      })
    }

    function refusedSweep(refusal: GarbageCollectionRefusal) {
      return create(GarbageCollectionSweepSchema, {
        finishedAt: timestampFromDate(sweptAt),
        onDemand: false,
        totalChunks: 400n,
        referencedChunks: 100n,
        deleteChunks: 300n,
        deleteBytes: 3n * 1024n ** 3n,
        refusal,
      })
    }

    function preview(refusal: GarbageCollectionRefusal) {
      return create(PreviewGarbageCollectionResponseSchema, {
        totalChunks: 400n,
        referencedChunks: 100n,
        deleteChunks: 300n,
        deleteBytes: 3n * 1024n ** 3n,
        refusal,
      })
    }

    type RunCall = {
      workerId: string
      ignoreGracePeriod: boolean
      allowLargeSweep: boolean
    }

    function renderGc(options: {
      sweep: ReturnType<typeof refusedSweep> | undefined
      preview?: GarbageCollectionRefusal | 'error'
    }) {
      let lastSweep = options.sweep
      const runCalls: RunCall[] = []
      const sweepReads = vi.fn()
      const previewCalls = vi.fn()
      renderPortal({
        initialPath: '/admin/workers',
        iamHandlers: {
          getViewer: () => superAdminViewer(),
          listWorkers: () =>
            create(ListWorkersResponseSchema, { workers: [gcWorker()] }),
          getLastGarbageCollection: () => {
            sweepReads()
            return create(GetLastGarbageCollectionResponseSchema, {
              lastSweep,
            })
          },
          previewGarbageCollection: () => {
            previewCalls()
            if (options.preview === 'error') {
              throw new ConnectError('gateway unreachable', Code.Unavailable)
            }
            return preview(
              options.preview ?? GarbageCollectionRefusal.TOO_LARGE,
            )
          },
          runWorker: (req) => {
            runCalls.push({
              workerId: req.workerId,
              ignoreGracePeriod: req.ignoreGracePeriod,
              allowLargeSweep: req.allowLargeSweep,
            })
            lastSweep = create(GarbageCollectionSweepSchema, {
              finishedAt: timestampFromDate(sweptAt),
              onDemand: true,
              allowLargeSweep: req.allowLargeSweep,
              totalChunks: 400n,
              referencedChunks: 100n,
              deleteChunks: 300n,
              deleteBytes: 3n * 1024n ** 3n,
              deletedCount: 300n,
            })
            return create(RunWorkerResponseSchema, {
              worker: gcWorker(),
              run: create(WorkerRunSchema, {
                status: WorkerRunStatus.SUCCEEDED,
                summary: 'Deleted 300 unreferenced files',
              }),
            })
          },
        },
      })
      return { runCalls, sweepReads, previewCalls }
    }

    it('says when the Gateway has not finished a sweep yet, and Refresh rereads it', async () => {
      const { sweepReads } = renderGc({ sweep: undefined })
      expect(
        await screen.findByText(
          'The Gateway has not finished a sweep since it started.',
        ),
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Approve sweep' }),
      ).not.toBeInTheDocument()

      const reads = sweepReads.mock.calls.length
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
      await waitFor(() =>
        expect(sweepReads.mock.calls.length).toBeGreaterThan(reads),
      )
    })

    it('warns to check the data folder mounts on a no-references refusal, with no approval', async () => {
      renderGc({ sweep: refusedSweep(GarbageCollectionRefusal.NO_REFERENCES) })
      expect(
        await screen.findByText(/Check the Gateway's data folder mounts/),
      ).toBeInTheDocument()
      expect(screen.getByText(/^Hourly sweep ended/)).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Approve sweep' }),
      ).not.toBeInTheDocument()
    })

    it('asks to repair or delete quarantined files on a damaged-manifests refusal, with no approval', async () => {
      renderGc({
        sweep: refusedSweep(GarbageCollectionRefusal.DAMAGED_MANIFESTS),
      })
      expect(
        await screen.findByText(/Repair or delete each quarantined file/),
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Approve sweep' }),
      ).not.toBeInTheDocument()
    })

    it('approves one large sweep after a fresh preview and shows the outcome', async () => {
      const { runCalls, sweepReads, previewCalls } = renderGc({
        sweep: refusedSweep(GarbageCollectionRefusal.TOO_LARGE),
      })

      expect(
        await screen.findByText(/more than half of all stored chunks/),
      ).toBeInTheDocument()
      // The minimum grace period cannot be combined with an approval.
      expect(
        screen.getByRole('checkbox', {
          name: 'Use 1-hour minimum grace period',
        }),
      ).toHaveAttribute('aria-disabled', 'true')
      expect(
        screen.getByText(
          'Not available while a large sweep waits for approval.',
        ),
      ).toBeInTheDocument()
      expect(previewCalls).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'Approve sweep' }))

      const dialog = await screen.findByRole('alertdialog')
      expect(
        await within(dialog).findByText(
          /deletes 300 of 400 chunks \(3 GB\).*cannot be undone/,
        ),
      ).toBeInTheDocument()
      expect(previewCalls).toHaveBeenCalledTimes(1)
      expect(runCalls).toHaveLength(0)

      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Approve and sweep' }),
      )

      expect(
        await screen.findByText(
          'Deleted 300 unused files (3 GB). Large sweep approved.',
        ),
      ).toBeInTheDocument()
      expect(runCalls).toEqual([
        {
          workerId: 'storage-gc',
          ignoreGracePeriod: false,
          allowLargeSweep: true,
        },
      ])
      expect(sweepReads.mock.calls.length).toBeGreaterThanOrEqual(2)
      expect(
        screen.queryByRole('button', { name: 'Approve sweep' }),
      ).not.toBeInTheDocument()
    })

    it('offers a plain run when the fresh preview is no longer too large', async () => {
      const { runCalls } = renderGc({
        sweep: refusedSweep(GarbageCollectionRefusal.TOO_LARGE),
        preview: GarbageCollectionRefusal.UNSPECIFIED,
      })

      fireEvent.click(
        await screen.findByRole('button', { name: 'Approve sweep' }),
      )
      const dialog = await screen.findByRole('alertdialog')
      expect(
        await within(dialog).findByText('The sweep is no longer too large'),
      ).toBeInTheDocument()
      expect(
        within(dialog).queryByRole('button', { name: 'Approve and sweep' }),
      ).not.toBeInTheDocument()

      fireEvent.click(within(dialog).getByRole('button', { name: 'Run now' }))

      expect(
        await screen.findByText('Deleted 300 unused files (3 GB).'),
      ).toBeInTheDocument()
      expect(runCalls).toEqual([
        {
          workerId: 'storage-gc',
          ignoreGracePeriod: false,
          allowLargeSweep: false,
        },
      ])
    })

    it('shows the new refusal with no confirm button when the fresh preview refuses for another reason', async () => {
      const { runCalls } = renderGc({
        sweep: refusedSweep(GarbageCollectionRefusal.TOO_LARGE),
        preview: GarbageCollectionRefusal.NO_REFERENCES,
      })

      fireEvent.click(
        await screen.findByRole('button', { name: 'Approve sweep' }),
      )
      const dialog = await screen.findByRole('alertdialog')
      expect(
        await within(dialog).findByText('This sweep cannot be approved'),
      ).toBeInTheDocument()
      expect(
        within(dialog).getByText(/Check the Gateway's data folder mounts/),
      ).toBeInTheDocument()
      expect(
        within(dialog).queryByRole('button', { name: 'Approve and sweep' }),
      ).not.toBeInTheDocument()
      expect(
        within(dialog).queryByRole('button', { name: 'Run now' }),
      ).not.toBeInTheDocument()

      fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
      expect(runCalls).toHaveLength(0)
    })

    it('shows a failed preview with only Close', async () => {
      const { runCalls } = renderGc({
        sweep: refusedSweep(GarbageCollectionRefusal.TOO_LARGE),
        preview: 'error',
      })

      fireEvent.click(
        await screen.findByRole('button', { name: 'Approve sweep' }),
      )
      const dialog = await screen.findByRole('alertdialog')
      expect(
        await within(dialog).findByText('Could not check the sweep'),
      ).toBeInTheDocument()
      expect(
        within(dialog).getByText('gateway unreachable'),
      ).toBeInTheDocument()
      expect(
        within(dialog).queryByRole('button', { name: 'Approve and sweep' }),
      ).not.toBeInTheDocument()

      fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
      expect(runCalls).toHaveLength(0)
    })
  })
})
