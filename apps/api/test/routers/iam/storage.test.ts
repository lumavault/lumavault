import { randomUUID } from 'node:crypto'
import { Code, ConnectError } from '@connectrpc/connect'
import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { HOUSEHOLD_OWNER_ROLE } from '#/auth/constants.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import { setSharedLibraryCapBytes } from '#/data/iam/shared-library-cap/update-shared-library-cap.js'
import {
  iamHouseholds,
  iamInstanceSettings,
  iamObjectClaims,
  iamUploadReservations,
} from '#/db/schemas/iam.js'
import type { IamApp } from '#/iam/constants.js'
import type { DiskUsage, StorageGateway } from '#/lib/storage-gateway.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { auditDuring } from '#test/support/audit.js'
import {
  createTestContext,
  signUp,
  type TestUser,
} from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { iamClient } from '#test/support/rpc.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let adminHeaders: Headers
let adminId: string
let homeId: string
let owner: TestUser
let smithsId: string

// What the fake Gateway reports; null makes it unreachable.
let disk: DiskUsage | null

const MEASURED_AT = new Date('2026-12-01T00:00:00Z')

const gateway = {
  async getDiskUsage() {
    if (!disk) {
      throw new ConnectError('connection refused', Code.Unavailable)
    }
    return disk
  },
} as unknown as StorageGateway

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
}

async function storage() {
  const res = await iamClient(app, adminHeaders).getInstanceStorage({})
  return res.storage!
}

async function setUsage(householdId: string, used: bigint, reserved: bigint) {
  await database.db
    .update(iamHouseholds)
    .set({ usedBytes: used, reservedBytes: reserved })
    .where(eq(iamHouseholds.householdId, householdId))
}

async function setLimit(bytes: bigint | null) {
  await database.db
    .update(iamInstanceSettings)
    .set({ storageLimitBytes: bytes })
}

async function addSharedClaim(app: IamApp, bytes: bigint) {
  await database.db
    .insert(iamObjectClaims)
    .values({ objectId: randomUUID(), app, bytes, householdId: null })
}

async function addSharedReservation(app: IamApp, bytes: bigint) {
  await database.db.insert(iamUploadReservations).values({
    userId: adminId,
    app,
    bytes,
    expiresAt: new Date(Date.now() + 60_000),
  })
}

// Pool: Home 100 + 10, Smiths 2000 + 500, Cinema 1000 + 40 + 3000, Arcade 300 + 6.
const POOL_USED = 110n + 2500n + 4040n + 306n

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database, {
    gateway,
    apps: [
      { app: 'cinema', sharedLibraryInFlightBytes: async () => 3000n },
      // Photos has no shared library, so its hook never counts.
      { app: 'photos', sharedLibraryInFlightBytes: async () => 99_999n },
    ],
  })
  app = createApp(ctx, await loadModules())

  // Setup checks its limit against the disk, so the fake Gateway answers from the start.
  disk = {
    totalBytes: 100_000n,
    freeBytes: 50_000n,
    lumavaultBytes: 0n,
    reserveBytes: 1000n,
    measuredAt: MEASURED_AT,
  }
  let setCookie: string[] = []
  await iamClient(app).completeSetup(
    {
      name: 'Root',
      email: 'root@example.com',
      password: 'correct horse battery',
      householdName: 'Home',
      storageLimitBytes: 20_000n,
    },
    { onHeader: (h) => (setCookie = h.getSetCookie()) },
  )
  adminHeaders = new Headers({
    cookie: setCookie.map((c) => c.split(';')[0]).join('; '),
  })
  const viewer = await iamClient(app, adminHeaders).getViewer({})
  adminId = viewer.user!.id
  homeId = viewer.household!.id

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
    storageCapBytes: 5000n,
    enabledApps: ['photos'],
    memberLimit: 4,
  })
  smithsId = org.id

  await setUsage(homeId, 100n, 10n)
  await setUsage(smithsId, 2000n, 500n)
  await addSharedClaim('cinema', 1000n)
  await addSharedReservation('cinema', 40n)
  await addSharedClaim('arcade', 300n)
  await addSharedReservation('arcade', 6n)
  await setSharedLibraryCapBytes(ctx.db, 'cinema', 8000n)
})

afterAll(async () => {
  await database?.drop()
})

describe('GetInstanceStorage', () => {
  it('needs a session', async () => {
    expect(await codeOf(iamClient(app).getInstanceStorage({}))).toBe(
      Code.Unauthenticated,
    )
  })

  it('refuses a household Owner who is not Super-Admin', async () => {
    expect(
      await codeOf(iamClient(app, owner.headers).getInstanceStorage({})),
    ).toBe(Code.PermissionDenied)
  })

  it('breaks the pool down by household and shared library', async () => {
    await setLimit(20_000n)
    disk = {
      totalBytes: 100_000n,
      freeBytes: 50_000n,
      lumavaultBytes: 7000n,
      reserveBytes: 1000n,
      measuredAt: MEASURED_AT,
    }
    const res = await storage()

    expect(res.limitBytes).toBe(20_000n)
    expect(res.poolUsedBytes).toBe(POOL_USED)
    expect(res.poolRemainingBytes).toBe(20_000n - POOL_USED)
    expect(res.disk).toMatchObject({
      totalBytes: 100_000n,
      freeBytes: 50_000n,
      lumavaultBytes: 7000n,
      reserveBytes: 1000n,
      ceilingBytes: POOL_USED + 49_000n,
      holdsLimit: true,
    })
    expect(res.disk?.measuredAt?.seconds).toBe(
      BigInt(MEASURED_AT.getTime() / 1000),
    )
    expect(
      res.households.map((h) => ({
        householdId: h.householdId,
        name: h.name,
        capBytes: h.capBytes,
        usedBytes: h.usedBytes,
        reservedBytes: h.reservedBytes,
      })),
    ).toEqual([
      expect.objectContaining({
        householdId: homeId,
        name: 'Home',
        usedBytes: 100n,
        reservedBytes: 10n,
      }),
      {
        householdId: smithsId,
        name: 'Smiths',
        capBytes: 5000n,
        usedBytes: 2000n,
        reservedBytes: 500n,
      },
    ])
    expect(
      res.sharedLibraries.map((l) => ({
        app: l.app,
        capBytes: l.capBytes,
        storedBytes: l.storedBytes,
        handUploadsInFlightBytes: l.handUploadsInFlightBytes,
        downloadsInFlightBytes: l.downloadsInFlightBytes,
      })),
    ).toEqual([
      {
        app: App.CINEMA,
        capBytes: 8000n,
        storedBytes: 1000n,
        handUploadsInFlightBytes: 40n,
        downloadsInFlightBytes: 3000n,
      },
      {
        app: App.ARCADE,
        capBytes: undefined,
        storedBytes: 300n,
        handUploadsInFlightBytes: 6n,
        downloadsInFlightBytes: 0n,
      },
    ])
  })

  it('reports when the disk can no longer hold the limit', async () => {
    await setLimit(20_000n)
    disk = {
      totalBytes: 100_000n,
      freeBytes: 2000n,
      lumavaultBytes: 7000n,
      reserveBytes: 1000n,
      measuredAt: MEASURED_AT,
    }
    const res = await storage()
    expect(res.disk?.ceilingBytes).toBe(POOL_USED + 1000n)
    expect(res.disk?.holdsLimit).toBe(false)
  })

  it('floors the pool remaining at zero when usage passes the limit', async () => {
    await setLimit(1000n)
    const res = await storage()
    expect(res.poolRemainingBytes).toBe(0n)
  })

  it('leaves limit fields unset before a limit is set', async () => {
    await setLimit(null)
    const res = await storage()
    expect(res.limitBytes).toBeUndefined()
    expect(res.poolRemainingBytes).toBeUndefined()
    expect(res.disk?.holdsLimit).toBeUndefined()
    expect(res.disk?.ceilingBytes).toBeGreaterThan(0n)
  })

  it('still returns the database numbers when the Gateway is unreachable', async () => {
    await setLimit(20_000n)
    disk = null
    const res = await storage()
    expect(res.disk).toBeUndefined()
    expect(res.poolUsedBytes).toBe(POOL_USED)
    expect(res.poolRemainingBytes).toBe(20_000n - POOL_USED)
    expect(res.households).toHaveLength(2)
    expect(res.sharedLibraries).toHaveLength(2)
  })
})

describe('SetInstanceStorageLimit', () => {
  // Ceiling is POOL_USED + 9000 with this disk.
  const roomyDisk: DiskUsage = {
    totalBytes: 100_000n,
    freeBytes: 10_000n,
    lumavaultBytes: 7000n,
    reserveBytes: 1000n,
    measuredAt: MEASURED_AT,
  }

  async function setLimitRpc(limitBytes: bigint, headers = adminHeaders) {
    return iamClient(app, headers).setInstanceStorageLimit({ limitBytes })
  }

  it('refuses a household Owner who is not Super-Admin', async () => {
    disk = roomyDisk
    expect(await codeOf(setLimitRpc(POOL_USED, owner.headers))).toBe(
      Code.PermissionDenied,
    )
  })

  it('refuses a limit below pool usage, and audits nothing', async () => {
    await setLimit(null)
    disk = roomyDisk
    const rows = await auditDuring(
      ctx.db,
      'instance.storage_limit_set',
      async () => {
        expect(await codeOf(setLimitRpc(POOL_USED - 1n))).toBe(
          Code.FailedPrecondition,
        )
      },
    )
    expect(rows).toEqual([])
    expect((await storage()).limitBytes).toBeUndefined()
  })

  it('audits who changed the limit, from what, to what', async () => {
    await setLimit(null)
    disk = roomyDisk
    const rows = await auditDuring(ctx.db, 'instance.storage_limit_set', () =>
      setLimitRpc(POOL_USED),
    )
    expect(rows).toEqual([
      expect.objectContaining({
        actorUserId: adminId,
        actorEmail: 'root@example.com',
        householdId: null,
        targetType: 'instance',
        before: { limitBytes: null },
        after: { limitBytes: POOL_USED.toString() },
      }),
    ])
  })

  it('refuses a limit above the disk ceiling', async () => {
    await setLimit(null)
    disk = roomyDisk
    expect(await codeOf(setLimitRpc(POOL_USED + 9001n))).toBe(
      Code.FailedPrecondition,
    )
    expect((await storage()).limitBytes).toBeUndefined()
  })

  it('refuses while the Gateway is unreachable', async () => {
    await setLimit(null)
    disk = null
    expect(await codeOf(setLimitRpc(POOL_USED))).toBe(Code.Unavailable)
  })

  it('accepts the floor, the ceiling, and anything between', async () => {
    disk = roomyDisk
    for (const limitBytes of [
      POOL_USED,
      POOL_USED + 4000n,
      POOL_USED + 9000n,
    ]) {
      const res = await setLimitRpc(limitBytes)
      expect(res.storage?.limitBytes).toBe(limitBytes)
      expect(res.storage?.disk?.holdsLimit).toBe(true)
    }
  })
})

describe('SetSharedLibraryCap', () => {
  // Cinema holds 1000 + 40 + 3000.
  const CINEMA_HELD = 4040n

  async function setCap(
    library: App,
    capBytes: bigint | undefined,
    headers = adminHeaders,
  ) {
    return iamClient(app, headers).setSharedLibraryCap({
      app: library,
      capBytes,
    })
  }

  function capOf(res: Awaited<ReturnType<typeof setCap>>, library: App) {
    return res.storage?.sharedLibraries.find((l) => l.app === library)?.capBytes
  }

  it('refuses a household Owner who is not Super-Admin', async () => {
    expect(await codeOf(setCap(App.CINEMA, 9000n, owner.headers))).toBe(
      Code.PermissionDenied,
    )
  })

  it('refuses an app with no shared library', async () => {
    expect(await codeOf(setCap(App.PHOTOS, 9000n))).toBe(Code.InvalidArgument)
  })

  it('refuses a cap below what the library holds', async () => {
    await setSharedLibraryCapBytes(ctx.db, 'cinema', 8000n)
    expect(await codeOf(setCap(App.CINEMA, CINEMA_HELD - 1n))).toBe(
      Code.FailedPrecondition,
    )
    const cinema = (await storage()).sharedLibraries.find(
      (l) => l.app === App.CINEMA,
    )
    expect(cinema?.capBytes).toBe(8000n)
  })

  it('accepts a cap at exactly what the library holds', async () => {
    const res = await setCap(App.CINEMA, CINEMA_HELD)
    expect(capOf(res, App.CINEMA)).toBe(CINEMA_HELD)
  })

  it('audits the cap change with the app and old cap', async () => {
    await setSharedLibraryCapBytes(ctx.db, 'arcade', 7000n)
    const rows = await auditDuring(ctx.db, 'instance.library_cap_set', () =>
      setCap(App.ARCADE, 6000n),
    )
    expect(rows).toEqual([
      expect.objectContaining({
        actorUserId: adminId,
        targetType: 'app',
        targetId: 'arcade',
        before: { capBytes: '7000' },
        after: { capBytes: '6000' },
      }),
    ])
  })

  it('audits nothing when the cap is refused', async () => {
    const rows = await auditDuring(
      ctx.db,
      'instance.library_cap_set',
      async () => {
        expect(await codeOf(setCap(App.CINEMA, CINEMA_HELD - 1n))).toBe(
          Code.FailedPrecondition,
        )
      },
    )
    expect(rows).toEqual([])
  })

  it('sets and clears the Arcade cap', async () => {
    expect(capOf(await setCap(App.ARCADE, 5000n), App.ARCADE)).toBe(5000n)
    expect(capOf(await setCap(App.ARCADE, undefined), App.ARCADE)).toBe(
      undefined,
    )
  })
})
