import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  AuditAction,
  WorkerRunStatus,
  WorkerRunTrigger,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { HOUSEHOLD_OWNER_ROLE } from '#/auth/constants.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import { auditAction } from '#/db/schemas/iam.js'
import {
  auditActionFromWire,
  auditActionToWire,
} from '#/routers/iam/convert.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { createWorkerRegistry } from '#/services/workers/index.js'
import {
  createTestContext,
  recordingEmail,
  signUp,
  type TestUser,
} from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { captureLogs } from '#test/support/logs.js'
import { iamClient } from '#test/support/rpc.js'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let adminHeaders: Headers
let adminId: string
let owner: TestUser
let householdId: string

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
}

// One worker that succeeds and one that always fails, both started by their timers.
const registry = createWorkerRegistry([
  {
    id: 'tidy',
    name: 'Tidy',
    description: 'Always works.',
    schedule: 'Hourly',
    async run() {
      return 'tidied 3 rows'
    },
  },
  {
    id: 'nightly',
    name: 'Overnight backup',
    description: 'Fails every night.',
    schedule: 'Every night',
    async run() {
      throw new Error('disk quota exceeded')
    },
  },
])

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database, {
    email: recordingEmail(),
    workers: registry,
  })
  app = createApp(ctx, await loadModules())

  let setCookie: string[] = []
  await iamClient(app).completeSetup(
    {
      name: 'Root',
      email: 'root@example.com',
      password: 'correct horse battery',
      householdName: 'Home',
      storageLimitBytes: 0n,
    },
    { onHeader: (h) => (setCookie = h.getSetCookie()) },
  )
  adminHeaders = new Headers({
    cookie: setCookie.map((c) => c.split(';')[0]).join('; '),
  })
  adminId = (await iamClient(app, adminHeaders).getViewer({})).user!.id

  owner = await signUp(ctx, 'smith@example.com')
  const org = await createOrganization(ctx.db, {
    name: 'Smiths',
    createdAt: new Date(),
  })
  await createMember(ctx.db, {
    organizationId: org.id,
    userId: owner.id,
    role: HOUSEHOLD_OWNER_ROLE,
    createdAt: new Date(),
  })
  await createHousehold(ctx.db, {
    householdId: org.id,
    storageCapBytes: 10n * 2n ** 30n,
    enabledApps: ['photos'],
    memberLimit: 4,
  })
  householdId = org.id

  await iamClient(app, adminHeaders).updateHouseholdAllowance({
    householdId,
    allowance: { memberLimit: 2 },
    updateMask: { paths: ['member_limit'] },
  })

  const logs = captureLogs()
  try {
    await registry.runScheduled(ctx, 'tidy')
    await registry.runScheduled(ctx, 'nightly')
  } finally {
    logs.restore()
  }
})

afterAll(async () => {
  await database.drop()
})

describe('access', () => {
  const calls: [
    string,
    (c: ReturnType<typeof iamClient>) => Promise<unknown>,
  ][] = [
    ['ListAuditEvents', (c) => c.listAuditEvents({})],
    ['ListWorkerRuns', (c) => c.listWorkerRuns({})],
  ]

  it.each(calls)('%s needs a session', async (_name, call) => {
    expect(await codeOf(call(iamClient(app)))).toBe(Code.Unauthenticated)
  })

  it.each(calls)(
    '%s refuses a household Owner who is not Super-Admin',
    async (_name, call) => {
      expect(await codeOf(call(iamClient(app, owner.headers)))).toBe(
        Code.PermissionDenied,
      )
    },
  )
})

describe('ListAuditEvents', () => {
  it('lists a recent audited action newest first, with its household and values', async () => {
    const { events } = await iamClient(app, adminHeaders).listAuditEvents({})
    const times = events.map((e) => e.createdAt!.seconds)
    expect(times).toEqual([...times].sort((a, b) => Number(b - a)))

    const update = events.find(
      (e) => e.action === AuditAction.HOUSEHOLD_ALLOWANCE_UPDATE,
    )
    expect(update).toMatchObject({
      actorUserId: adminId,
      actorEmail: 'root@example.com',
      householdId,
      householdName: 'Smiths',
      targetType: 'household',
      targetId: householdId,
      before: { memberLimit: 4, enabledApps: ['photos'] },
      after: { memberLimit: 2, storageCapBytes: (10n * 2n ** 30n).toString() },
    })
  })

  it('filters by search text, household, action and time', async () => {
    const client = iamClient(app, adminHeaders)
    const byAction = await client.listAuditEvents({
      action: AuditAction.HOUSEHOLD_ALLOWANCE_UPDATE,
    })
    expect(byAction.events).toHaveLength(1)

    const byHousehold = await client.listAuditEvents({ householdId })
    expect(byHousehold.events.map((e) => e.householdId)).toEqual([householdId])

    const byActor = await client.listAuditEvents({ query: 'ROOT@' })
    expect(byActor.events.length).toBeGreaterThan(0)
    expect(
      byActor.events.every((e) => e.actorEmail === 'root@example.com'),
    ).toBe(true)
    expect((await client.listAuditEvents({ query: 'r%t' })).events).toEqual([])

    // Root acts on Smiths, so only the household name can match this.
    const byHouseholdName = await client.listAuditEvents({ query: 'SMITHS' })
    expect(
      byHouseholdName.events.some((e) => e.actorEmail === 'root@example.com'),
    ).toBe(true)
    expect(
      byHouseholdName.events.every(
        (e) => e.householdName === 'Smiths' || /smiths/i.test(e.actorEmail),
      ),
    ).toBe(true)

    const future = timestampFromDate(new Date(Date.now() + 60_000))
    expect((await client.listAuditEvents({ since: future })).events).toEqual([])
    expect(
      (await client.listAuditEvents({ until: future })).events.length,
    ).toBe((await client.listAuditEvents({})).events.length)
  })

  it('pages through every row without repeats', async () => {
    const client = iamClient(app, adminHeaders)
    const all = (await client.listAuditEvents({})).events.map((e) => e.id)
    const seen: string[] = []
    let pageToken = ''
    do {
      const page = await client.listAuditEvents({ pageSize: 1, pageToken })
      seen.push(...page.events.map((e) => e.id))
      pageToken = page.nextPageToken
    } while (pageToken)
    expect(seen).toEqual(all)
  })

  it('rejects an unknown action or a bad page token', async () => {
    const client = iamClient(app, adminHeaders)
    expect(
      await codeOf(client.listAuditEvents({ action: 999 as AuditAction })),
    ).toBe(Code.InvalidArgument)
    expect(await codeOf(client.listAuditEvents({ pageToken: 'nope' }))).toBe(
      Code.InvalidArgument,
    )
  })

  it('maps every stored action to its own wire value and back', () => {
    const wire = auditAction.enumValues.map(auditActionToWire)
    expect(wire).not.toContain(AuditAction.UNSPECIFIED)
    expect(new Set(wire).size).toBe(auditAction.enumValues.length)
    expect(wire.map(auditActionFromWire)).toEqual(auditAction.enumValues)
  })
})

describe('ListWorkerRuns', () => {
  it('lists a failed worker run with its error', async () => {
    const { runs } = await iamClient(app, adminHeaders).listWorkerRuns({})
    expect(runs.map((r) => r.workerId)).toEqual(['nightly', 'tidy'])
    expect(runs[0]).toMatchObject({
      workerId: 'nightly',
      actorEmail: '',
      run: {
        status: WorkerRunStatus.FAILED,
        trigger: WorkerRunTrigger.SCHEDULED,
        summary: 'disk quota exceeded',
      },
    })
  })

  it('shows who started a manual run', async () => {
    const client = iamClient(app, adminHeaders)
    await client.runWorker({ workerId: 'tidy' })
    const { runs } = await client.listWorkerRuns({ workerId: 'tidy' })
    expect(runs[0]).toMatchObject({
      actorEmail: 'root@example.com',
      run: { trigger: WorkerRunTrigger.MANUAL },
    })
  })

  it('filters by worker, status and time', async () => {
    const client = iamClient(app, adminHeaders)
    const failed = await client.listWorkerRuns({
      status: WorkerRunStatus.FAILED,
    })
    expect(failed.runs.map((r) => r.workerId)).toEqual(['nightly'])

    const tidy = await client.listWorkerRuns({ workerId: 'tidy' })
    expect(tidy.runs.every((r) => r.workerId === 'tidy')).toBe(true)

    // The worker name lives in code, the id and result text in Postgres; search covers all three.
    const workersOf = async (query: string) =>
      new Set(
        (await client.listWorkerRuns({ query })).runs.map((r) => r.workerId),
      )
    expect(await workersOf('OVERNIGHT')).toEqual(new Set(['nightly']))
    expect(await workersOf('tid')).toEqual(new Set(['tidy']))
    expect(await workersOf('quota')).toEqual(new Set(['nightly']))
    expect(await workersOf('no such run')).toEqual(new Set())

    const future = timestampFromDate(new Date(Date.now() + 60_000))
    expect((await client.listWorkerRuns({ since: future })).runs).toEqual([])
    expect(
      await codeOf(client.listWorkerRuns({ status: 9 as WorkerRunStatus })),
    ).toBe(Code.InvalidArgument)
  })
})
