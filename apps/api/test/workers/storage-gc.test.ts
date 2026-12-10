import {
  Code,
  ConnectError,
  GarbageCollectionRefusal,
  type RunGarbageCollectionOptions,
} from '@lumavault/sdk'
import { STORAGE_GC_MIN_GRACE_MS } from '#/constants.js'
import type { ModuleContext } from '#/server/modules.js'
import { SYSTEM_ACTOR } from '#/services/audit/index.js'
import type { WorkerRunOptions } from '#/services/workers/index.js'
import { module } from '#/workers/storage-gc.js'
import { describe, expect, it } from 'vitest'

const worker = module.workers![0]!

function fakeGateway(
  refusal: GarbageCollectionRefusal,
  runResult: () => Promise<number> = async () => 7,
) {
  const runs: Array<RunGarbageCollectionOptions | undefined> = []
  let previews = 0
  const ctx = {
    gateway: {
      async previewGarbageCollection() {
        previews++
        return {
          totalChunks: 300n,
          referencedChunks: 100n,
          deleteChunks: 200n,
          deleteBytes: 1n << 30n,
          refusal,
        }
      },
      async runGarbageCollection(options?: RunGarbageCollectionOptions) {
        runs.push(options)
        return runResult()
      },
    },
  } as unknown as ModuleContext
  return { ctx, runs, previews: () => previews }
}

const options = (o: Partial<WorkerRunOptions> = {}): WorkerRunOptions => ({
  ignoreGracePeriod: false,
  allowLargeSweep: false,
  actor: SYSTEM_ACTOR,
  trigger: 'manual',
  ...o,
})

describe('storage-gc worker', () => {
  it('runs a plain sweep without previewing', async () => {
    const gw = fakeGateway(GarbageCollectionRefusal.TOO_LARGE)
    expect(await worker.run(gw.ctx, options())).toBe(
      'Deleted 7 unreferenced files',
    )
    expect(gw.previews()).toBe(0)
    expect(gw.runs).toEqual([{}])
  })

  it('keeps the 1 hour grace for a forced run', async () => {
    const gw = fakeGateway(GarbageCollectionRefusal.UNSPECIFIED)
    expect(
      await worker.run(gw.ctx, options({ ignoreGracePeriod: true })),
    ).toBe('Deleted 7 unreferenced files (minimum grace period)')
    expect(gw.runs).toEqual([{ gracePeriodMs: STORAGE_GC_MIN_GRACE_MS }])
  })

  it('lifts the guard for an approved sweep refused as too large', async () => {
    const gw = fakeGateway(GarbageCollectionRefusal.TOO_LARGE)
    expect(await worker.run(gw.ctx, options({ allowLargeSweep: true }))).toBe(
      'Deleted 7 unreferenced files (large sweep approved)',
    )
    expect(gw.runs).toEqual([{ allowLargeSweep: true }])
  })

  it('runs an approved sweep with the guard on when nothing is refused', async () => {
    const gw = fakeGateway(GarbageCollectionRefusal.UNSPECIFIED)
    expect(await worker.run(gw.ctx, options({ allowLargeSweep: true }))).toBe(
      'Deleted 7 unreferenced files',
    )
    expect(gw.runs).toEqual([{}])
  })

  it.each([
    [GarbageCollectionRefusal.NO_REFERENCES, /check the data folder mounts/],
    [GarbageCollectionRefusal.DAMAGED_MANIFESTS, /repair or delete them/],
  ])(
    'fails an approved sweep refused for reason %i without sweeping',
    async (refusal, message) => {
      const gw = fakeGateway(refusal)
      const err = await worker
        .run(gw.ctx, options({ allowLargeSweep: true }))
        .catch((e: unknown) => ConnectError.from(e))
      expect(err).toMatchObject({ code: Code.FailedPrecondition })
      expect((err as ConnectError).rawMessage).toMatch(message)
      expect(gw.runs).toEqual([])
    },
  )

  it('reports a sweep the API stopped waiting for as possibly still running', async () => {
    const gw = fakeGateway(GarbageCollectionRefusal.TOO_LARGE, async () => {
      throw new ConnectError('timed out', Code.DeadlineExceeded)
    })
    expect(await worker.run(gw.ctx, options({ allowLargeSweep: true }))).toBe(
      'Sweep may still be running on the Gateway after the API stopped waiting; see the last sweep result',
    )
  })

  it('fails on any other Gateway error', async () => {
    const gw = fakeGateway(GarbageCollectionRefusal.UNSPECIFIED, async () => {
      throw new ConnectError('disk gone', Code.Internal)
    })
    await expect(worker.run(gw.ctx, options())).rejects.toMatchObject({
      code: Code.Internal,
    })
  })
})
