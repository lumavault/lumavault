import { Code, ConnectError } from '@connectrpc/connect'
import { App, Role } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { getAuditEvents } from '#/data/iam/audit-event/get-audit-event.js'
import { user } from '#/db/schemas/auth.js'
import { iamHouseholds } from '#/db/schemas/iam.js'
import { IAM_APPS, SETUP_STORAGE_CAP_BYTES } from '#/iam/constants.js'
import type { DiskUsage, StorageGateway } from '#/lib/storage-gateway.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { createTestContext, signUp } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { iamClient, TEST_MANIFEST_HASH } from '#test/support/rpc.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

interface Server {
  database: TestDatabase
  ctx: ModuleContext
  app: Hono
}

const servers: Server[] = []

// Free space above the reserve is 1000 bytes, and the pool is empty, so the ceiling is 1000.
const CEILING = 1000n

// What the fake Gateway reports; null makes it unreachable.
let disk: DiskUsage | null = {
  totalBytes: 10_000n,
  freeBytes: 1500n,
  lumavaultBytes: 0n,
  reserveBytes: 500n,
  measuredAt: new Date('2026-12-01T00:00:00Z'),
}

const gateway = {
  async getDiskUsage() {
    if (!disk) {
      throw new ConnectError('connection refused', Code.Unavailable)
    }
    return disk
  },
} as unknown as StorageGateway

// Setup closes for good once it runs, so each scenario gets its own fresh database.
async function freshServer(env: Record<string, string> = {}): Promise<Server> {
  const database = await createTestDatabase()
  await pushAllSchemas(database)
  const ctx = createTestContext(database, { env, gateway })
  const server = { database, ctx, app: createApp(ctx, await loadModules()) }
  servers.push(server)
  return server
}

afterAll(async () => {
  await Promise.all(servers.map((s) => s.database.drop()))
})

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
}

const setup = {
  name: 'Root',
  email: 'root@example.com',
  password: 'correct horse battery',
  householdName: 'Home',
  storageLimitBytes: 800n,
}

/** Runs setup and returns headers carrying the session cookie it set. */
async function completeSetup(app: Hono, input = setup): Promise<Headers> {
  let setCookie: string[] = []
  await iamClient(app).completeSetup(input, {
    onHeader: (h) => (setCookie = h.getSetCookie()),
  })
  const cookie = setCookie.map((c) => c.split(';')[0]).join('; ')
  return new Headers({ cookie })
}

describe('first-run setup', () => {
  let server: Server

  beforeAll(async () => {
    server = await freshServer()
  })

  it('reports that setup is needed on a fresh install', async () => {
    expect(await iamClient(server.app).getSetupStatus({})).toMatchObject({
      needsSetup: true,
      adminEmailRequired: false,
      portalUrl: server.ctx.config.portalUrl,
      storageLimitCeilingBytes: CEILING,
    })
  })

  it('leaves the ceiling unset when the Gateway cannot be reached', async () => {
    const saved = disk
    disk = null
    try {
      const status = await iamClient(server.app).getSetupStatus({})
      expect(status.needsSetup).toBe(true)
      expect(status.storageLimitCeilingBytes).toBeUndefined()
    } finally {
      disk = saved
    }
  })

  it('rejects bad input before touching anything', async () => {
    const client = iamClient(server.app)
    expect(
      await codeOf(client.completeSetup({ ...setup, password: 'short' })),
    ).toBe(Code.InvalidArgument)
    expect(await codeOf(client.completeSetup({ ...setup, name: '  ' }))).toBe(
      Code.InvalidArgument,
    )
    expect(
      await codeOf(client.completeSetup({ ...setup, householdName: '' })),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(client.completeSetup({ ...setup, email: 'not-an-email' })),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        client.completeSetup({ ...setup, storageLimitBytes: undefined }),
      ),
    ).toBe(Code.InvalidArgument)
    expect((await iamClient(server.app).getSetupStatus({})).needsSetup).toBe(
      true,
    )
  })

  it('refuses a limit above the ceiling, or when the Gateway cannot be reached', async () => {
    const client = iamClient(server.app)
    expect(
      await codeOf(
        client.completeSetup({ ...setup, storageLimitBytes: CEILING + 1n }),
      ),
    ).toBe(Code.FailedPrecondition)
    const saved = disk
    disk = null
    try {
      expect(await codeOf(client.completeSetup(setup))).toBe(Code.Unavailable)
    } finally {
      disk = saved
    }
    expect((await client.getSetupStatus({})).needsSetup).toBe(true)
    expect(await server.database.db.select().from(user)).toHaveLength(0)
  })

  it('makes exactly one admin when three calls race', async () => {
    const results = await Promise.all(
      ['a', 'b', 'c'].map((who) =>
        codeOf(
          iamClient(server.app).completeSetup({
            ...setup,
            email: `${who}@example.com`,
          }),
        ),
      ),
    )
    expect(results.filter((r) => r === 'ok')).toHaveLength(1)
    expect(results.filter((r) => r === Code.FailedPrecondition)).toHaveLength(2)
    const users = await server.database.db.select().from(user)
    expect(users).toHaveLength(1)
    expect(users[0]?.role).toBe(SUPER_ADMIN_ROLE)
    // Only the call that won is audited.
    const audited = await getAuditEvents(server.ctx.db, {
      action: 'setup.complete',
    })
    expect(audited).toHaveLength(1)
    expect(audited[0]?.actorUserId).toBe(users[0]?.id)
  })

  it('stays closed afterwards', async () => {
    expect((await iamClient(server.app).getSetupStatus({})).needsSetup).toBe(
      false,
    )
    expect(
      await codeOf(
        iamClient(server.app).completeSetup({
          ...setup,
          email: 'late@example.com',
        }),
      ),
    ).toBe(Code.FailedPrecondition)
  })

  it('stops reporting the ceiling', async () => {
    const status = await iamClient(server.app).getSetupStatus({})
    expect(status.storageLimitCeilingBytes).toBeUndefined()
  })
})

describe('the setup response', () => {
  let server: Server
  let headers: Headers

  beforeAll(async () => {
    server = await freshServer()
    headers = await completeSetup(server.app, {
      ...setup,
      email: 'Root@Example.com',
    })
  })

  it('signs the browser in as a Super-Admin who owns a household with every app', async () => {
    const viewer = await iamClient(server.app, headers).getViewer({})
    expect(viewer.user).toMatchObject({
      email: 'root@example.com',
      isSuperAdmin: true,
    })
    expect(viewer.role).toBe(Role.OWNER)
    expect(viewer.household).toMatchObject({
      name: 'Home',
      ownerUserId: viewer.user?.id,
    })
    expect(viewer.household?.allowance).toMatchObject({
      storageCapBytes: SETUP_STORAGE_CAP_BYTES,
      enabledApps: [App.PHOTOS, App.CINEMA, App.ARCADE],
      memberLimit: 4,
    })
    expect(viewer.household?.allowance?.enabledApps).toHaveLength(
      IAM_APPS.length,
    )
    expect(viewer.usage).toMatchObject({
      usedBytes: 0n,
      reservedBytes: 0n,
      remainingBytes: SETUP_STORAGE_CAP_BYTES,
    })
  })

  it('audits setup as done by the new admin', async () => {
    const viewer = await iamClient(server.app, headers).getViewer({})
    expect(
      await getAuditEvents(server.ctx.db, { action: 'setup.complete' }),
    ).toEqual([
      expect.objectContaining({
        actorUserId: viewer.user!.id,
        actorEmail: 'root@example.com',
        householdId: viewer.household!.id,
        targetType: 'instance',
        after: {
          name: 'Root',
          email: 'root@example.com',
          householdName: 'Home',
          storageLimitBytes: setup.storageLimitBytes.toString(),
        },
      }),
    ])
  })

  it('stores the instance limit for the storage RPC', async () => {
    const res = await iamClient(server.app, headers).getInstanceStorage({})
    expect(res.storage?.limitBytes).toBe(setup.storageLimitBytes)
  })

  it('accepts a zero limit', async () => {
    const other = await freshServer()
    expect(
      await codeOf(
        iamClient(other.app).completeSetup({ ...setup, storageLimitBytes: 0n }),
      ),
    ).toBe('ok')
  })

  it('lets the admin sign in again with the same password', async () => {
    const res = await server.ctx.auth.api.signInEmail({
      body: { email: 'root@example.com', password: setup.password },
    })
    expect(res.token).toBeTruthy()
  })

  it('lets the new admin upload right away', async () => {
    const res = await iamClient(server.app, headers).prepareUpload({
      app: App.CINEMA,
      sizeBytes: 100n,
      sharedLibrary: true,
      manifestHash: TEST_MANIFEST_HASH,
    })
    expect(res.uploadTicket).toBeTruthy()
  })
})

describe('a preset admin email', () => {
  let server: Server

  beforeAll(async () => {
    server = await freshServer({ LUMAVAULT_ADMIN_EMAIL: 'owner@example.com' })
  })

  it('is reported and enforced, ignoring case', async () => {
    expect(
      (await iamClient(server.app).getSetupStatus({})).adminEmailRequired,
    ).toBe(true)
    expect(
      await codeOf(
        iamClient(server.app).completeSetup({
          ...setup,
          email: 'someone@example.com',
        }),
      ),
    ).toBe(Code.PermissionDenied)
    expect(
      await codeOf(
        iamClient(server.app).completeSetup({
          ...setup,
          email: 'Owner@Example.com',
        }),
      ),
    ).toBe('ok')
  })
})

describe('GetViewer', () => {
  let server: Server
  let adminHeaders: Headers
  let householdId: string

  beforeAll(async () => {
    server = await freshServer()
    adminHeaders = await completeSetup(server.app)
    householdId = (await iamClient(server.app, adminHeaders).getViewer({}))
      .household!.id
  })

  it('requires a session, and works over GET', async () => {
    expect(await codeOf(iamClient(server.app).getViewer({}))).toBe(
      Code.Unauthenticated,
    )
    const viewer = await iamClient(server.app, adminHeaders, {
      useHttpGet: true,
    }).getViewer({})
    expect(viewer.user?.isSuperAdmin).toBe(true)
  })

  it('returns no household for someone in none', async () => {
    const outsider = await signUp(server.ctx, 'outsider@example.com')
    const viewer = await iamClient(server.app, outsider.headers).getViewer({})
    expect(viewer.user).toMatchObject({
      email: 'outsider@example.com',
      isSuperAdmin: false,
    })
    expect(viewer.household).toBeUndefined()
    expect(viewer.usage).toBeUndefined()
    expect(viewer.role).toBe(Role.UNSPECIFIED)
  })

  it('floors remaining bytes at zero', async () => {
    await server.database.db
      .update(iamHouseholds)
      .set({ storageCapBytes: 10n, usedBytes: 50n, reservedBytes: 0n })
      .where(eq(iamHouseholds.householdId, householdId))

    const admin = await iamClient(server.app, adminHeaders).getViewer({})
    expect(admin.usage).toMatchObject({ usedBytes: 50n, remainingBytes: 0n })
  })
})
