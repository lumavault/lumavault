import { Code, ConnectError } from '@connectrpc/connect'
import type { ModuleContext } from '#/server/modules.js'
import {
  createWorkerRegistry,
  type WorkerDefinition,
} from '#/services/workers/index.js'
import { describe, expect, it } from 'vitest'

const unusedCtx = {} as ModuleContext

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
}

describe('createWorkerRegistry', () => {
  it('rejects duplicate worker IDs at registration time', () => {
    const def: WorkerDefinition = {
      id: 'dup',
      name: 'Dup',
      description: 'First',
      schedule: 'Every hour',
      run: async () => 'ok',
    }
    expect(() => createWorkerRegistry([def, { ...def }])).toThrow(/twice/)
  })

  it('lists workers, runs one, and records its last run result', async () => {
    let tick = 1000
    const registry = createWorkerRegistry(
      [
        {
          id: 'gc',
          name: 'Chunk GC',
          description: 'Deletes unreferenced chunks.',
          schedule: 'Every 1 hour',
          supportsIgnoreGracePeriod: true,
          async run(_ctx, { ignoreGracePeriod }) {
            tick += 250
            return ignoreGracePeriod ? 'Deleted 3 (forced)' : 'Deleted 0'
          },
        },
      ],
      () => new Date(tick),
    )

    expect(registry.list()).toEqual([
      {
        id: 'gc',
        name: 'Chunk GC',
        description: 'Deletes unreferenced chunks.',
        schedule: 'Every 1 hour',
        supportsIgnoreGracePeriod: true,
        running: false,
        lastRun: undefined,
      },
    ])

    const res = await registry.run(unusedCtx, 'gc', { ignoreGracePeriod: true })
    expect(res.run).toEqual({
      status: 'succeeded',
      summary: 'Deleted 3 (forced)',
      startedAt: new Date(1000),
      finishedAt: new Date(1250),
      durationMs: 250,
    })
    expect(res.worker.running).toBe(false)
    expect(res.worker.lastRun).toEqual(res.run)
    expect(registry.list()[0]?.lastRun).toEqual(res.run)
  })

  it('rejects unknown workers, unsupported ignoreGracePeriod, and concurrent runs', async () => {
    let finish!: () => void
    const started = new Promise<void>((resolve) => {
      finish = resolve
    })
    let release!: () => void
    const blocker = new Promise<void>((resolve) => {
      release = resolve
    })

    const registry = createWorkerRegistry([
      {
        id: 'slow',
        name: 'Slow',
        description: 'Blocks until released.',
        schedule: 'Every 15 minutes',
        async run() {
          finish()
          await blocker
          return 'Done'
        },
      },
    ])

    expect(await codeOf(registry.run(unusedCtx, 'missing'))).toBe(Code.NotFound)
    expect(
      await codeOf(
        registry.run(unusedCtx, 'slow', { ignoreGracePeriod: true }),
      ),
    ).toBe(Code.InvalidArgument)

    const first = registry.run(unusedCtx, 'slow')
    await started
    expect(registry.list()[0]?.running).toBe(true)
    expect(await codeOf(registry.run(unusedCtx, 'slow'))).toBe(
      Code.FailedPrecondition,
    )

    release()
    await first
    expect(registry.list()[0]?.running).toBe(false)
  })

  it('records failed runs in memory and rethrows ConnectErrors', async () => {
    const registry = createWorkerRegistry([
      {
        id: 'broken',
        name: 'Broken',
        description: 'Fails.',
        schedule: 'Manual',
        async run() {
          throw new ConnectError('gateway unreachable', Code.Unavailable)
        },
      },
    ])

    expect(await codeOf(registry.run(unusedCtx, 'broken'))).toBe(
      Code.Unavailable,
    )
    expect(registry.list()[0]).toMatchObject({
      running: false,
      lastRun: {
        status: 'failed',
        summary: 'gateway unreachable',
      },
    })
  })
})
