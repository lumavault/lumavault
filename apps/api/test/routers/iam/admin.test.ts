import { randomUUID } from 'node:crypto'
import { Code, ConnectError } from '@connectrpc/connect'
import { GarbageCollectionRefusal as GatewayRefusal } from '@lumavault/sdk'
import {
  App,
  GarbageCollectionRefusal,
  WorkerRunStatus,
  WorkerRunTrigger,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import {
  HOUSEHOLD_MEMBER_ROLE,
  HOUSEHOLD_OWNER_ROLE,
} from '#/auth/constants.js'
import { STORAGE_GC_MIN_GRACE_MS } from '#/constants.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import { user as authUser, invitation } from '#/db/schemas/auth.js'
import { iamHouseholdInvites, iamHouseholds } from '#/db/schemas/iam.js'
import { DEFAULT_MEMBER_LIMIT } from '#/iam/constants.js'
import { MAX_PAGE_SIZE } from '#/lib/constants.js'
import { hashSecret } from '#/lib/secrets.js'
import { HOUSEHOLD_INVITE_PATH } from '#/routes.js'
import { createApp } from '#/server/app.js'
import {
  loadModules,
  workerDefinitions,
  type ModuleContext,
} from '#/server/modules.js'
import { createWorkerRegistry } from '#/services/workers/index.js'
import { CINEMA_ART_WORKER_ID } from '#/workers/cinema-art/index.js'
import { CINEMA_DETAILS_WORKER_ID } from '#/workers/cinema-details/index.js'
import { CINEMA_MATCHER_WORKER_ID } from '#/workers/cinema-matcher/index.js'
import { IAM_RESERVATION_SWEEPER_WORKER_ID } from '#/workers/iam-sweeper.js'
import { STORAGE_GC_WORKER_ID } from '#/workers/storage-gc.js'
import { auditDuring } from '#test/support/audit.js'
import {
  createTestContext,
  recordingEmail,
  signUp,
  TEST_WEB_ORIGIN,
  type TestUser,
} from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { captureLogs } from '#test/support/logs.js'
import { iamClient } from '#test/support/rpc.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let email: ReturnType<typeof recordingEmail>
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

const allowance = {
  storageCapBytes: 10n * 2n ** 30n,
  enabledApps: [App.PHOTOS, App.CINEMA],
  memberLimit: 6,
}

/** A household owned by a new user, created straight in the database. */
async function makeHousehold(
  name: string,
  ownerEmail: string,
): Promise<{ id: string; owner: TestUser }> {
  const user = await signUp(ctx, ownerEmail)
  const org = await createOrganization(ctx.db, { name, createdAt: new Date() })
  await createMember(ctx.db, {
    organizationId: org.id,
    userId: user.id,
    role: HOUSEHOLD_OWNER_ROLE,
    createdAt: new Date(),
  })
  await createHousehold(ctx.db, {
    householdId: org.id,
    storageCapBytes: allowance.storageCapBytes,
    enabledApps: ['photos'],
    memberLimit: 4,
  })
  return { id: org.id, owner: user }
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  email = recordingEmail()
  ctx = createTestContext(database, { email })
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

  const made = await makeHousehold('Smiths', 'smith@example.com')
  householdId = made.id
  owner = made.owner
})

afterAll(async () => {
  await database.drop()
})

describe('Super-Admin access', () => {
  const calls: [
    string,
    (c: ReturnType<typeof iamClient>) => Promise<unknown>,
  ][] = [
    [
      'CreateHouseholdInvite',
      (c) => c.createHouseholdInvite({ email: 'x@example.com', allowance }),
    ],
    ['ListHouseholdInvites', (c) => c.listHouseholdInvites({})],
    [
      'RevokeHouseholdInvite',
      (c) => c.revokeHouseholdInvite({ inviteId: randomUUID() }),
    ],
    ['ListHouseholds', (c) => c.listHouseholds({})],
    [
      'UpdateHouseholdAllowance',
      (c) => c.updateHouseholdAllowance({ householdId: 'h', allowance }),
    ],
    ['ListUsers', (c) => c.listUsers({})],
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

describe('household creation invites', () => {
  it('stores only the hash of the emailed link and returns the link once', async () => {
    const res = await iamClient(app, adminHeaders).createHouseholdInvite({
      email: ' New@Example.com ',
      allowance,
      note: ' cousin ',
    })
    expect(
      res.inviteUrl.startsWith(`${TEST_WEB_ORIGIN}${HOUSEHOLD_INVITE_PATH}`),
    ).toBe(true)
    expect(res.invite).toMatchObject({
      email: 'new@example.com',
      note: 'cousin',
      allowance,
    })

    const token = res.inviteUrl.slice(
      `${TEST_WEB_ORIGIN}${HOUSEHOLD_INVITE_PATH}`.length,
    )
    const [row] = await ctx.db
      .select()
      .from(iamHouseholdInvites)
      .where(eq(iamHouseholdInvites.id, res.invite!.id))
    expect(row!.tokenHash).toBe(hashSecret(token))
    expect(row!.createdBy).toBe(adminId)
    expect(email.sent.at(-1)).toEqual({
      kind: 'household-invite',
      to: 'new@example.com',
      url: res.inviteUrl,
    })

    const expiresIn = Number(res.invite!.expiresAt!.seconds) * 1000 - Date.now()
    expect(expiresIn).toBeGreaterThan(6.9 * 24 * 3600 * 1000)
    expect(expiresIn).toBeLessThanOrEqual(7 * 24 * 3600 * 1000)
  })

  it('replaces an open invite for the same email', async () => {
    const client = iamClient(app, adminHeaders)
    const first = await client.createHouseholdInvite({
      email: 'twice@example.com',
      allowance,
    })
    const second = await client.createHouseholdInvite({
      email: 'twice@example.com',
      allowance,
    })
    const open = (await client.listHouseholdInvites({})).invites.filter(
      (i) => i.email === 'twice@example.com',
    )
    expect(open.map((i) => i.id)).toEqual([second.invite!.id])
    expect(first.invite!.id).not.toBe(second.invite!.id)
  })

  it('uses the default member limit when none is given', async () => {
    const res = await iamClient(app, adminHeaders).createHouseholdInvite({
      email: 'default@example.com',
      allowance: { ...allowance, memberLimit: 0 },
    })
    expect(res.invite!.allowance!.memberLimit).toBe(DEFAULT_MEMBER_LIMIT)
  })

  it('rejects a bad email or allowance', async () => {
    const client = iamClient(app, adminHeaders)
    const bad = [
      { email: 'not-an-email', allowance },
      { email: 'a@example.com' },
      {
        email: 'a@example.com',
        allowance: { ...allowance, storageCapBytes: 0n },
      },
      {
        email: 'a@example.com',
        allowance: { ...allowance, storageCapBytes: 2n ** 63n },
      },
      { email: 'a@example.com', allowance: { ...allowance, enabledApps: [] } },
      {
        email: 'a@example.com',
        allowance: { ...allowance, enabledApps: [App.UNSPECIFIED] },
      },
    ]
    for (const req of bad) {
      expect(await codeOf(client.createHouseholdInvite(req))).toBe(
        Code.InvalidArgument,
      )
    }
  })

  it('revokes an invite once and refuses a used or unknown one', async () => {
    const client = iamClient(app, adminHeaders)
    const { invite } = await client.createHouseholdInvite({
      email: 'revoke@example.com',
      allowance,
    })
    await client.revokeHouseholdInvite({ inviteId: invite!.id })
    await client.revokeHouseholdInvite({ inviteId: invite!.id })
    expect(
      (await client.listHouseholdInvites({})).invites.map((i) => i.id),
    ).not.toContain(invite!.id)

    const used = await client.createHouseholdInvite({
      email: 'used@example.com',
      allowance,
    })
    await ctx.db
      .update(iamHouseholdInvites)
      .set({ redeemedAt: new Date() })
      .where(eq(iamHouseholdInvites.id, used.invite!.id))
    expect(
      await codeOf(client.revokeHouseholdInvite({ inviteId: used.invite!.id })),
    ).toBe(Code.FailedPrecondition)
    expect(
      (await client.listHouseholdInvites({})).invites.map((i) => i.id),
    ).not.toContain(used.invite!.id)

    expect(
      await codeOf(client.revokeHouseholdInvite({ inviteId: randomUUID() })),
    ).toBe(Code.NotFound)
    expect(
      await codeOf(client.revokeHouseholdInvite({ inviteId: 'nope' })),
    ).toBe(Code.InvalidArgument)
  })
})

describe('households', () => {
  it('lists every household with its owner, usage, and counts', async () => {
    await ctx.db.insert(invitation).values({
      id: randomUUID(),
      organizationId: householdId,
      email: 'pending@example.com',
      role: HOUSEHOLD_MEMBER_ROLE,
      status: 'pending',
      expiresAt: new Date(Date.now() + 3600_000),
      inviterId: owner.id,
    })
    const { households } = await iamClient(app, adminHeaders).listHouseholds({})
    const smiths = households.find((h) => h.household?.id === householdId)
    expect(smiths).toMatchObject({
      household: { name: 'Smiths', ownerUserId: owner.id },
      owner: { id: owner.id, email: owner.email },
      usage: {
        usedBytes: 0n,
        reservedBytes: 0n,
        remainingBytes: allowance.storageCapBytes,
      },
      memberCount: 1,
      pendingInviteCount: 1,
    })
    expect(households.map((h) => h.household?.name)).toContain('Home')
  })

  it("searches households by name and by their Owner's name or email", async () => {
    const lake = await makeHousehold('Lakeside', 'harbor-owner@example.com')
    await ctx.db
      .update(authUser)
      .set({ name: 'Marisol Quint' })
      .where(eq(authUser.id, lake.owner.id))
    const client = iamClient(app, adminHeaders)
    const idsOf = async (query: string) =>
      (await client.listHouseholds({ query })).households.map(
        (h) => h.household!.id,
      )
    expect(await idsOf('lakesi')).toEqual([lake.id])
    expect(await idsOf('HARBOR-OWNER@')).toEqual([lake.id])
    expect(await idsOf('marisol q')).toEqual([lake.id])
    expect(await idsOf('lake%')).toEqual([])
  })

  it('pages through households without repeats', async () => {
    for (let i = 0; i < 3; i++) {
      await makeHousehold(`Paged ${i}`, `paged${i}@example.com`)
    }
    const client = iamClient(app, adminHeaders)
    const seen: string[] = []
    let pageToken = ''
    do {
      const page = await client.listHouseholds({ pageSize: 2, pageToken })
      expect(page.households.length).toBeLessThanOrEqual(2)
      seen.push(...page.households.map((h) => h.household!.id))
      pageToken = page.nextPageToken
    } while (pageToken)
    const all = (
      await client.listHouseholds({ pageSize: MAX_PAGE_SIZE + 1 })
    ).households.map((h) => h.household!.id)
    expect(seen).toEqual(all)
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen.length).toBeGreaterThanOrEqual(5)

    // A search pages through its own matches, so a match past the first page is still found.
    const matched: string[] = []
    pageToken = ''
    do {
      const page = await client.listHouseholds({
        query: 'PAGED',
        pageSize: 1,
        pageToken,
      })
      matched.push(...page.households.map((h) => h.household!.name))
      pageToken = page.nextPageToken
    } while (pageToken)
    expect(matched).toEqual(['Paged 0', 'Paged 1', 'Paged 2'])

    expect(await codeOf(client.listHouseholds({ pageToken: 'garbage' }))).toBe(
      Code.InvalidArgument,
    )
    expect(await codeOf(client.listHouseholds({ pageSize: -1 }))).toBe(
      Code.InvalidArgument,
    )
  })

  it('refuses a storage cap below what the household holds', async () => {
    const client = iamClient(app, adminHeaders)
    await ctx.db
      .update(iamHouseholds)
      .set({ usedBytes: 1500n, reservedBytes: 500n })
      .where(eq(iamHouseholds.householdId, householdId))

    expect(
      await codeOf(
        client.updateHouseholdAllowance({
          householdId,
          allowance: { ...allowance, storageCapBytes: 1999n },
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    const smiths = (
      await client.listHouseholds({ pageSize: MAX_PAGE_SIZE })
    ).households.find((h) => h.household?.id === householdId)
    expect(smiths!.household!.allowance!.storageCapBytes).toBe(
      allowance.storageCapBytes,
    )
  })

  it('changes only the masked allowance fields, down to what the household holds', async () => {
    const client = iamClient(app, adminHeaders)
    const capOnly = await client.updateHouseholdAllowance({
      householdId,
      allowance: { storageCapBytes: 2000n },
      updateMask: { paths: ['storage_cap_bytes'] },
    })
    expect(capOnly.household!.allowance).toMatchObject({
      storageCapBytes: 2000n,
      enabledApps: [App.PHOTOS],
      memberLimit: 4,
    })

    const all = await client.updateHouseholdAllowance({
      householdId,
      allowance: {
        storageCapBytes: 2000n,
        enabledApps: [App.ARCADE],
        memberLimit: 1,
      },
    })
    expect(all.household!.allowance).toMatchObject({
      storageCapBytes: 2000n,
      enabledApps: [App.ARCADE],
      memberLimit: 1,
    })
    expect(all.household!.ownerUserId).toBe(owner.id)

    const smiths = (
      await client.listHouseholds({ pageSize: MAX_PAGE_SIZE })
    ).households.find((h) => h.household?.id === householdId)
    expect(smiths!.usage!.remainingBytes).toBe(0n)
  })

  it('rejects a bad allowance update', async () => {
    const client = iamClient(app, adminHeaders)
    const bad = [
      { householdId, allowance, updateMask: { paths: ['name'] } },
      {
        householdId,
        allowance: { ...allowance, memberLimit: 0 },
        updateMask: { paths: ['member_limit'] },
      },
      {
        householdId,
        allowance: { ...allowance, enabledApps: [] },
        updateMask: { paths: ['enabled_apps'] },
      },
      { householdId, updateMask: { paths: ['member_limit'] } },
      { householdId: '', allowance },
    ]
    for (const req of bad) {
      expect(await codeOf(client.updateHouseholdAllowance(req))).toBe(
        Code.InvalidArgument,
      )
    }
    expect(
      await codeOf(
        client.updateHouseholdAllowance({ householdId: 'missing', allowance }),
      ),
    ).toBe(Code.NotFound)
  })
})

describe('users', () => {
  it('finds users by name or email, ignoring case, with wildcards taken literally', async () => {
    await signUp(ctx, 'ada_lovelace@example.com')
    await signUp(ctx, 'adaxlovelace@example.com')
    const client = iamClient(app, adminHeaders)
    expect(
      (await client.listUsers({ query: 'ADA_' })).users.map((u) => u.email),
    ).toEqual(['ada_lovelace@example.com'])
    expect((await client.listUsers({ query: 'lovelace' })).users).toHaveLength(
      2,
    )
    expect((await client.listUsers({ query: '%' })).users).toHaveLength(0)
    const root = (await client.listUsers({ query: 'root' })).users[0]
    expect(root).toMatchObject({ id: adminId, isSuperAdmin: true })
  })

  it('pages through users without repeats', async () => {
    const client = iamClient(app, adminHeaders)
    const seen: string[] = []
    let pageToken = ''
    do {
      const page = await client.listUsers({ pageSize: 3, pageToken })
      seen.push(...page.users.map((u) => u.id))
      pageToken = page.nextPageToken
    } while (pageToken)
    const all = (await client.listUsers({ pageSize: MAX_PAGE_SIZE })).users.map(
      (u) => u.id,
    )
    expect(seen).toEqual(all)
    expect(new Set(seen).size).toBe(seen.length)
  })
})

describe('workers', () => {
  it('rejects ListWorkers and RunWorker for non-admins', async () => {
    const regular = iamClient(app, owner.headers)
    expect(await codeOf(regular.listWorkers({}))).toBe(Code.PermissionDenied)
    expect(
      await codeOf(regular.runWorker({ workerId: STORAGE_GC_WORKER_ID })),
    ).toBe(Code.PermissionDenied)
  })

  it('lists all registered workers and runs them on demand', async () => {
    const gcCalls: Array<{ gracePeriodMs?: number } | undefined> = []
    const modules = await loadModules()
    const devCtx = createTestContext(database, {
      email,
      workers: createWorkerRegistry(workerDefinitions(modules)),
      gateway: {
        ...ctx.gateway,
        async runGarbageCollection(options) {
          gcCalls.push(options)
          return options?.gracePeriodMs === STORAGE_GC_MIN_GRACE_MS ? 4 : 0
        },
      },
    })
    const devApp = createApp(devCtx, modules)
    const admin = iamClient(devApp, adminHeaders)

    const { workers } = await admin.listWorkers({})
    expect(workers.map((w) => w.id)).toEqual(
      expect.arrayContaining([
        STORAGE_GC_WORKER_ID,
        IAM_RESERVATION_SWEEPER_WORKER_ID,
        CINEMA_MATCHER_WORKER_ID,
        CINEMA_ART_WORKER_ID,
        CINEMA_DETAILS_WORKER_ID,
      ]),
    )
    expect(
      workers.find((w) => w.id === STORAGE_GC_WORKER_ID)
        ?.supportsIgnoreGracePeriod,
    ).toBe(true)

    const defaultGc = await admin.runWorker({ workerId: STORAGE_GC_WORKER_ID })
    expect(gcCalls[0]).toEqual({})
    expect(defaultGc.run?.status).toBe(WorkerRunStatus.SUCCEEDED)
    expect(defaultGc.run?.summary).toBe('No unreferenced files deleted')

    const forcedGc = await admin.runWorker({
      workerId: STORAGE_GC_WORKER_ID,
      ignoreGracePeriod: true,
    })
    expect(gcCalls[1]).toEqual({ gracePeriodMs: STORAGE_GC_MIN_GRACE_MS })
    expect(forcedGc.run?.status).toBe(WorkerRunStatus.SUCCEEDED)
    expect(forcedGc.run?.summary).toBe(
      'Deleted 4 unreferenced files (minimum grace period)',
    )

    const sweep = await admin.runWorker({
      workerId: IAM_RESERVATION_SWEEPER_WORKER_ID,
    })
    expect(sweep.run?.status).toBe(WorkerRunStatus.SUCCEEDED)

    const matcher = await admin.runWorker({
      workerId: CINEMA_MATCHER_WORKER_ID,
    })
    expect(matcher.run?.status).toBe(WorkerRunStatus.SUCCEEDED)

    const art = await admin.runWorker({ workerId: CINEMA_ART_WORKER_ID })
    expect(art.run?.status).toBe(WorkerRunStatus.SUCCEEDED)

    // Subsequent ListWorkers reflects the saved lastRun for each worker.
    const after = await admin.listWorkers({})
    const gcAfter = after.workers.find((w) => w.id === STORAGE_GC_WORKER_ID)
    expect(gcAfter?.lastRun?.summary).toBe(
      'Deleted 4 unreferenced files (minimum grace period)',
    )
    expect(gcAfter?.lastRun?.trigger).toBe(WorkerRunTrigger.MANUAL)
  })

  it('shows a failing scheduled run with its error and failure count', async () => {
    const registry = createWorkerRegistry([
      {
        id: 'nightly',
        name: 'Nightly',
        description: 'Fails every night.',
        schedule: 'Every night',
        async run() {
          throw new Error('disk quota exceeded')
        },
      },
    ])
    const failCtx = createTestContext(database, { email, workers: registry })
    const logs = captureLogs()
    try {
      await registry.runScheduled(failCtx, 'nightly')
      await registry.runScheduled(failCtx, 'nightly')
    } finally {
      logs.restore()
    }

    const admin = iamClient(
      createApp(failCtx, await loadModules()),
      adminHeaders,
    )
    const { workers } = await admin.listWorkers({})
    const nightly = workers.find((w) => w.id === 'nightly')
    expect(nightly?.consecutiveFailures).toBe(2)
    expect(nightly?.lastSuccessAt).toBeUndefined()
    expect(nightly?.lastRun).toMatchObject({
      status: WorkerRunStatus.FAILED,
      trigger: WorkerRunTrigger.SCHEDULED,
      summary: 'disk quota exceeded',
    })
  })
})

describe('audit trail', () => {
  it('audits creating and revoking a household invite, once', async () => {
    const client = iamClient(app, adminHeaders)
    let inviteId = ''
    const created = await auditDuring(
      ctx.db,
      'household.invite_create',
      async () => {
        const res = await client.createHouseholdInvite({
          email: 'audited@example.com',
          allowance,
          note: 'for audit',
        })
        inviteId = res.invite!.id
      },
    )
    expect(created).toEqual([
      expect.objectContaining({
        actorUserId: adminId,
        actorEmail: 'root@example.com',
        targetType: 'household_invite',
        targetId: inviteId,
        after: expect.objectContaining({
          email: 'audited@example.com',
          storageCapBytes: allowance.storageCapBytes.toString(),
          enabledApps: ['photos', 'cinema'],
          memberLimit: 6,
          note: 'for audit',
        }),
      }),
    ])

    const revoked = await auditDuring(
      ctx.db,
      'household.invite_revoke',
      async () => {
        await client.revokeHouseholdInvite({ inviteId })
        // Revoking again changes nothing, so it writes no second row.
        await client.revokeHouseholdInvite({ inviteId })
        await codeOf(client.revokeHouseholdInvite({ inviteId: randomUUID() }))
      },
    )
    expect(revoked).toEqual([
      expect.objectContaining({
        actorUserId: adminId,
        targetId: inviteId,
        before: { email: 'audited@example.com' },
      }),
    ])
  })

  it('audits an allowance change with the old and new allowance', async () => {
    const audited = await makeHousehold('Audited', 'audit-owner@example.com')
    const client = iamClient(app, adminHeaders)
    const rows = await auditDuring(
      ctx.db,
      'household.allowance_update',
      async () => {
        expect(
          await codeOf(
            client.updateHouseholdAllowance({
              householdId: audited.id,
              allowance: { memberLimit: 0 },
              updateMask: { paths: ['member_limit'] },
            }),
          ),
        ).toBe(Code.InvalidArgument)
        await client.updateHouseholdAllowance({
          householdId: audited.id,
          allowance: { memberLimit: 2 },
          updateMask: { paths: ['member_limit'] },
        })
      },
    )
    expect(rows).toEqual([
      expect.objectContaining({
        actorUserId: adminId,
        householdId: audited.id,
        targetType: 'household',
        targetId: audited.id,
        before: {
          storageCapBytes: allowance.storageCapBytes.toString(),
          enabledApps: ['photos'],
          memberLimit: 4,
        },
        after: {
          storageCapBytes: allowance.storageCapBytes.toString(),
          enabledApps: ['photos'],
          memberLimit: 2,
        },
      }),
    ])
  })

  it('audits each worker run that started, with its flag and result', async () => {
    const runCtx = createTestContext(database, {
      email,
      workers: createWorkerRegistry([
        {
          id: 'freer',
          name: 'Freer',
          description: 'Frees things',
          schedule: 'Never',
          supportsIgnoreGracePeriod: true,
          run: async () => 'Freed 3 files',
        },
        {
          id: 'broken',
          name: 'Broken',
          description: 'Fails',
          schedule: 'Never',
          run: async () => {
            throw new Error('disk on fire')
          },
        },
      ]),
    })
    const admin = iamClient(
      createApp(runCtx, await loadModules()),
      adminHeaders,
    )
    const rows = await auditDuring(ctx.db, 'worker.run', async () => {
      await admin.runWorker({ workerId: 'freer', ignoreGracePeriod: true })
      expect(await codeOf(admin.runWorker({ workerId: 'broken' }))).toBe(
        Code.Internal,
      )
      // Refused before starting, so not audited.
      expect(await codeOf(admin.runWorker({ workerId: 'missing' }))).toBe(
        Code.NotFound,
      )
      expect(
        await codeOf(
          admin.runWorker({ workerId: 'broken', ignoreGracePeriod: true }),
        ),
      ).toBe(Code.InvalidArgument)
    })
    expect(rows).toEqual([
      expect.objectContaining({
        actorUserId: adminId,
        targetType: 'worker',
        targetId: 'freer',
        after: {
          ignoreGracePeriod: true,
          status: 'succeeded',
          summary: 'Freed 3 files',
        },
      }),
      expect.objectContaining({
        actorUserId: adminId,
        targetId: 'broken',
        after: {
          ignoreGracePeriod: false,
          status: 'failed',
          summary: 'disk on fire',
        },
      }),
    ])
  })
})

describe('storage garbage collection', () => {
  const preview = (refusal: GatewayRefusal) => ({
    totalChunks: 300n,
    referencedChunks: 100n,
    deleteChunks: 200n,
    deleteBytes: 4096n,
    refusal,
  })

  async function gcApp(refusal: GatewayRefusal) {
    const runs: Array<{ allowLargeSweep?: boolean } | undefined> = []
    const finishedAt = new Date('2026-12-10T08:00:00Z')
    const modules = await loadModules()
    const gcCtx = createTestContext(database, {
      email,
      workers: createWorkerRegistry(workerDefinitions(modules)),
      gateway: {
        ...ctx.gateway,
        async previewGarbageCollection() {
          return preview(refusal)
        },
        async getLastGarbageCollection() {
          return {
            ...preview(refusal),
            finishedAt,
            onDemand: false,
            allowLargeSweep: false,
            deletedCount: 0n,
            error: '',
          }
        },
        async runGarbageCollection(options) {
          runs.push(options)
          return 200
        },
      },
    })
    return {
      admin: iamClient(createApp(gcCtx, modules), adminHeaders),
      runs,
      finishedAt,
    }
  }

  it('refuses the preview, the last sweep and an approval for non-admins', async () => {
    const regular = iamClient(app, owner.headers)
    expect(await codeOf(regular.previewGarbageCollection({}))).toBe(
      Code.PermissionDenied,
    )
    expect(await codeOf(regular.getLastGarbageCollection({}))).toBe(
      Code.PermissionDenied,
    )
    expect(
      await codeOf(
        regular.runWorker({
          workerId: STORAGE_GC_WORKER_ID,
          allowLargeSweep: true,
        }),
      ),
    ).toBe(Code.PermissionDenied)
  })

  it('previews, approves and records a sweep refused as too large', async () => {
    const { admin, runs, finishedAt } = await gcApp(GatewayRefusal.TOO_LARGE)

    const { workers } = await admin.listWorkers({})
    const gc = workers.find((w) => w.id === STORAGE_GC_WORKER_ID)
    expect(gc?.supportsAllowLargeSweep).toBe(true)
    expect(
      workers.find((w) => w.id === CINEMA_ART_WORKER_ID)
        ?.supportsAllowLargeSweep,
    ).toBe(false)

    expect(await admin.previewGarbageCollection({})).toMatchObject({
      totalChunks: 300n,
      referencedChunks: 100n,
      deleteChunks: 200n,
      deleteBytes: 4096n,
      refusal: GarbageCollectionRefusal.TOO_LARGE,
    })
    const { lastSweep } = await admin.getLastGarbageCollection({})
    expect(lastSweep).toMatchObject({
      onDemand: false,
      deleteChunks: 200n,
      refusal: GarbageCollectionRefusal.TOO_LARGE,
    })
    expect(lastSweep?.finishedAt?.seconds).toBe(
      BigInt(finishedAt.getTime() / 1000),
    )

    const rows = await auditDuring(ctx.db, 'worker.run', async () => {
      const res = await admin.runWorker({
        workerId: STORAGE_GC_WORKER_ID,
        allowLargeSweep: true,
      })
      expect(res.run?.status).toBe(WorkerRunStatus.SUCCEEDED)
      expect(res.run?.summary).toBe(
        'Deleted 200 unreferenced files (large sweep approved)',
      )
    })
    expect(runs).toEqual([{ allowLargeSweep: true }])
    expect(rows).toEqual([
      expect.objectContaining({
        actorUserId: adminId,
        targetId: STORAGE_GC_WORKER_ID,
        after: {
          ignoreGracePeriod: false,
          largeSweepApproved: true,
          status: 'succeeded',
          summary: 'Deleted 200 unreferenced files (large sweep approved)',
        },
      }),
    ])

    const { runs: history } = await admin.listWorkerRuns({
      workerId: STORAGE_GC_WORKER_ID,
    })
    expect(history[0]).toMatchObject({
      actorEmail: 'root@example.com',
      run: { summary: 'Deleted 200 unreferenced files (large sweep approved)' },
    })
  })

  it.each([
    ['no references', GatewayRefusal.NO_REFERENCES],
    ['damaged manifests', GatewayRefusal.DAMAGED_MANIFESTS],
  ])('refuses an approval when the refusal is %s', async (_, refusal) => {
    const { admin, runs } = await gcApp(refusal)
    expect(
      await codeOf(
        admin.runWorker({
          workerId: STORAGE_GC_WORKER_ID,
          allowLargeSweep: true,
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(runs).toEqual([])
  })

  it('refuses an approval with a short grace or on another worker', async () => {
    const { admin, runs } = await gcApp(GatewayRefusal.TOO_LARGE)
    expect(
      await codeOf(
        admin.runWorker({
          workerId: STORAGE_GC_WORKER_ID,
          allowLargeSweep: true,
          ignoreGracePeriod: true,
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        admin.runWorker({
          workerId: CINEMA_ART_WORKER_ID,
          allowLargeSweep: true,
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(runs).toEqual([])
  })
})
