import { randomUUID } from 'node:crypto'
import { Code, ConnectError } from '@connectrpc/connect'
import { createWorkerRun } from '#/data/iam/worker-run/create-worker-run.js'
import { user } from '#/db/schemas/auth.js'
import { iamWorkerRuns } from '#/db/schemas/iam.js'
import {
  WORKER_RUN_ERROR_MAX_CHARS,
  WORKER_RUN_RETENTION_MS,
} from '#/services/workers/constants.js'
import {
  createWorkerRegistry,
  type WorkerDefinition,
} from '#/services/workers/index.js'
import { auditDuring } from '#test/support/audit.js'
import { createTestContext } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { captureLogs, type LogCapture } from '#test/support/logs.js'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'

let database: TestDatabase
let ctx: ReturnType<typeof createTestContext>
let adminId: string
let logs: LogCapture

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
  adminId = randomUUID()
  await database.db
    .insert(user)
    .values({ id: adminId, name: 'Root', email: 'root@example.com' })
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  logs = captureLogs()
  await database.db.delete(iamWorkerRuns)
})

afterEach(() => {
  logs.restore()
})

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
}

const adminActor = () => ({
  actorUserId: adminId,
  actorEmail: 'root@example.com',
  ip: null,
  userAgent: null,
})

/** A worker whose next runs fail or succeed in the order given. */
function scriptedWorker(results: Array<string | Error>): WorkerDefinition {
  return {
    id: 'flaky',
    name: 'Flaky',
    description: 'Fails on cue.',
    schedule: 'Every 5 minutes',
    async run() {
      const next = results.shift()
      if (next instanceof Error) {
        throw next
      }
      return next ?? 'Done'
    },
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

  it('lists workers, runs one, and saves its run', async () => {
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

    expect(await registry.list(ctx)).toEqual([
      {
        id: 'gc',
        name: 'Chunk GC',
        description: 'Deletes unreferenced chunks.',
        schedule: 'Every 1 hour',
        supportsIgnoreGracePeriod: true,
        supportsAllowLargeSweep: false,
        running: false,
        lastRun: undefined,
        lastSuccessAt: undefined,
        consecutiveFailures: 0,
      },
    ])

    const res = await registry.run(ctx, 'gc', { ignoreGracePeriod: true })
    expect(res.run).toEqual({
      status: 'succeeded',
      trigger: 'manual',
      summary: 'Deleted 3 (forced)',
      startedAt: new Date(1000),
      finishedAt: new Date(1250),
      durationMs: 250,
    })
    expect(res.worker).toMatchObject({
      running: false,
      lastRun: res.run,
      lastSuccessAt: new Date(1000),
      consecutiveFailures: 0,
    })
    expect((await registry.list(ctx))[0]?.lastRun).toEqual(res.run)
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

    expect(await codeOf(registry.run(ctx, 'missing'))).toBe(Code.NotFound)
    expect(
      await codeOf(registry.run(ctx, 'slow', { ignoreGracePeriod: true })),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(registry.run(ctx, 'slow', { allowLargeSweep: true })),
    ).toBe(Code.InvalidArgument)

    const first = registry.run(ctx, 'slow')
    await started
    expect((await registry.list(ctx))[0]?.running).toBe(true)
    expect(await codeOf(registry.run(ctx, 'slow'))).toBe(
      Code.FailedPrecondition,
    )
    // A timer tick during a run is skipped, not saved as a failure.
    await registry.runScheduled(ctx, 'slow')

    release()
    await first
    const [slow] = await registry.list(ctx)
    expect(slow?.running).toBe(false)
    expect(await database.db.select().from(iamWorkerRuns)).toHaveLength(1)
  })

  it('saves failing scheduled runs with their error and counts the streak', async () => {
    const registry = createWorkerRegistry([
      scriptedWorker([
        'Swept 2',
        new Error('database is on fire'),
        new ConnectError('gateway unreachable', Code.Unavailable),
      ]),
    ])

    await registry.runScheduled(ctx, 'flaky')
    const scheduled = await auditDuring(ctx.db, 'worker.run', async () => {
      await registry.runScheduled(ctx, 'flaky')
      await registry.runScheduled(ctx, 'flaky')
    })
    // Scheduled runs stay out of the audit trail.
    expect(scheduled).toEqual([])
    expect(logs.lines('error')).toContainEqual(
      expect.objectContaining({
        msg: 'scheduled worker failed',
        worker_id: 'flaky',
      }),
    )

    // A new registry over the same database stands in for an API restart.
    const restarted = createWorkerRegistry([scriptedWorker(['Swept 0'])])
    const [flaky] = await restarted.list(ctx)
    expect(flaky).toMatchObject({
      consecutiveFailures: 2,
      lastRun: {
        status: 'failed',
        trigger: 'scheduled',
        summary: 'gateway unreachable',
      },
    })
    expect(flaky?.lastSuccessAt).toBeInstanceOf(Date)

    const manual = await auditDuring(ctx.db, 'worker.run', async () => {
      const res = await restarted.run(ctx, 'flaky', { actor: adminActor() })
      expect(res.worker.consecutiveFailures).toBe(0)
      expect(res.run.trigger).toBe('manual')
    })
    expect(manual).toEqual([
      expect.objectContaining({ actorUserId: adminId, targetId: 'flaky' }),
    ])
    const rows = await database.db.select().from(iamWorkerRuns)
    expect(rows.find((r) => r.trigger === 'manual')?.actorUserId).toBe(adminId)
  })

  it('counts every failure when the worker never succeeded', async () => {
    const registry = createWorkerRegistry([
      scriptedWorker([new Error('one'), new Error('two'), new Error('three')]),
    ])
    for (let i = 0; i < 3; i++) {
      await registry.runScheduled(ctx, 'flaky')
    }
    const [flaky] = await registry.list(ctx)
    expect(flaky?.consecutiveFailures).toBe(3)
    expect(flaky?.lastSuccessAt).toBeUndefined()
  })

  it('caps saved error text and rethrows plain errors as internal', async () => {
    const registry = createWorkerRegistry([
      scriptedWorker([new Error('x'.repeat(WORKER_RUN_ERROR_MAX_CHARS + 50))]),
    ])
    expect(await codeOf(registry.run(ctx, 'flaky'))).toBe(Code.Internal)
    const [flaky] = await registry.list(ctx)
    expect(flaky?.lastRun?.summary).toHaveLength(WORKER_RUN_ERROR_MAX_CHARS)
  })

  it('deletes runs older than the retention window', async () => {
    const now = new Date('2030-06-01T00:00:00Z')
    const registry = createWorkerRegistry([scriptedWorker([])], () => now)
    const old = new Date(now.getTime() - WORKER_RUN_RETENTION_MS - 1)
    const recent = new Date(now.getTime() - WORKER_RUN_RETENTION_MS + 60_000)
    for (const startedAt of [old, recent]) {
      await createWorkerRun(ctx.db, {
        workerId: 'flaky',
        trigger: 'scheduled',
        status: 'failed',
        summary: 'boom',
        startedAt,
        finishedAt: startedAt,
      })
    }
    await createWorkerRun(ctx.db, {
      workerId: 'other',
      trigger: 'scheduled',
      status: 'succeeded',
      summary: 'kept',
      startedAt: old,
      finishedAt: old,
    })

    await registry.runScheduled(ctx, 'flaky')

    const rows = await database.db.select().from(iamWorkerRuns)
    expect(rows.map((r) => r.startedAt.getTime()).sort()).toEqual(
      [old, recent, now].map((d) => d.getTime()).sort(),
    )
    expect(rows.filter((r) => r.workerId === 'flaky')).toHaveLength(2)
  })
})

describe('large sweep approval', () => {
  it('passes the approval only to a worker that supports it, and never with a short grace', async () => {
    const seen: boolean[] = []
    const registry = createWorkerRegistry([
      {
        id: 'gc',
        name: 'Chunk GC',
        description: 'Deletes unreferenced chunks.',
        schedule: 'Every 1 hour',
        supportsIgnoreGracePeriod: true,
        supportsAllowLargeSweep: true,
        async run(_ctx, { allowLargeSweep }) {
          seen.push(allowLargeSweep)
          return 'ok'
        },
      },
    ])

    expect((await registry.list(ctx))[0]?.supportsAllowLargeSweep).toBe(true)
    await registry.run(ctx, 'gc', { allowLargeSweep: true })
    await registry.run(ctx, 'gc')
    expect(seen).toEqual([true, false])

    // Refused before starting, so the worker never sees it.
    expect(
      await codeOf(
        registry.run(ctx, 'gc', {
          allowLargeSweep: true,
          ignoreGracePeriod: true,
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(seen).toHaveLength(2)
  })
})
