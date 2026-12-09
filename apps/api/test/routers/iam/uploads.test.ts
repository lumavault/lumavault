import { Code, ConnectError } from '@connectrpc/connect'
import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createHouseholdFor } from '#/auth/server-helpers.js'
import { verifyTicket } from '#/auth/tickets.js'
import { user } from '#/db/schemas/auth.js'
import { iamHouseholds, iamUploadReservations } from '#/db/schemas/iam.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { reserveUpload } from '#/services/quotas/index.js'
import { createSweeper } from '#/workers/iam-sweeper.js'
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
import { createRoomyDiskGateway } from '#test/support/gateway.js'
import { iamClient, TEST_MANIFEST_HASH } from '#test/support/rpc.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let admin: TestUser
let member: TestUser
let outsider: TestUser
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

async function reserved(): Promise<bigint> {
  const [h] = await database.db
    .select()
    .from(iamHouseholds)
    .where(eq(iamHouseholds.householdId, householdId))
  return h!.reservedBytes
}

// PrepareUpload refuses household uploads until an app can claim them, so reserve directly.
async function reserveForHousehold(userId: string, sizeBytes: bigint) {
  return reserveUpload(ctx, {
    userId,
    app: 'photos',
    sizeBytes,
    billing: { kind: 'household', householdId },
  })
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database, { gateway: createRoomyDiskGateway() })
  app = createApp(ctx, await loadModules())

  admin = await signUp(ctx, 'admin@example.com')
  member = await signUp(ctx, 'member@example.com')
  outsider = await signUp(ctx, 'friend@example.com')
  owner = await signUp(ctx, 'owner@example.com')
  await database.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, owner.id))

  householdId = (await createHouseholdFor(ctx, admin.id, 'Home')).id
  await database.db
    .insert(iamHouseholds)
    .values({ householdId, storageCapBytes: 1000n, enabledApps: ['photos'] })
  await ctx.auth.api.addMember({
    body: { userId: member.id, organizationId: householdId, role: 'member' },
  })
})

afterAll(async () => {
  await database?.drop()
})

describe('PrepareUpload', () => {
  it('lets the Super-Admin upload to the shared Cinema library with a bound ticket, billing no one', async () => {
    const before = await reserved()
    const res = await iamClient(app, owner.headers).prepareUpload({
      app: App.CINEMA,
      sizeBytes: 10n ** 12n,
      sharedLibrary: true,
      manifestHash: TEST_MANIFEST_HASH,
    })
    expect(
      verifyTicket(ctx.config.ticketSecret, res.uploadTicket),
    ).toMatchObject({
      kind: 'up',
      namespace: 2,
      maxSizeBytes: 10n ** 12n,
      manifestHash: TEST_MANIFEST_HASH,
    })
    expect(res.reservationId).toMatch(/^[0-9a-f-]{36}$/)
    expect(await reserved()).toBe(before)
  })

  it('refuses household uploads in every app, without reserving', async () => {
    const before = await reserved()
    for (const target of [App.PHOTOS, App.CINEMA, App.ARCADE]) {
      for (const caller of [admin, member]) {
        expect(
          await codeOf(
            iamClient(app, caller.headers).prepareUpload({
              app: target,
              sizeBytes: 10n,
              manifestHash: TEST_MANIFEST_HASH,
            }),
          ),
        ).toBe(Code.Unimplemented)
      }
    }
    expect(await reserved()).toBe(before)
  })

  it('refuses shared Arcade uploads', async () => {
    expect(
      await codeOf(
        iamClient(app, owner.headers).prepareUpload({
          app: App.ARCADE,
          sizeBytes: 10n,
          sharedLibrary: true,
          manifestHash: TEST_MANIFEST_HASH,
        }),
      ),
    ).toBe(Code.Unimplemented)
  })

  it('does not let a Member upload to the shared library', async () => {
    expect(
      await codeOf(
        iamClient(app, member.headers).prepareUpload({
          app: App.CINEMA,
          sizeBytes: 1n,
          sharedLibrary: true,
          manifestHash: TEST_MANIFEST_HASH,
        }),
      ),
    ).toBe(Code.PermissionDenied)
  })

  it('needs a household or a sign-in', async () => {
    expect(
      await codeOf(
        iamClient(app, outsider.headers).prepareUpload({
          app: App.PHOTOS,
          sizeBytes: 1n,
          manifestHash: TEST_MANIFEST_HASH,
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(
      await codeOf(
        iamClient(app).prepareUpload({
          app: App.CINEMA,
          sizeBytes: 1n,
          sharedLibrary: true,
          manifestHash: TEST_MANIFEST_HASH,
        }),
      ),
    ).toBe(Code.Unauthenticated)
  })

  it('rejects a missing app, size, or manifest hash', async () => {
    const asOwner = iamClient(app, owner.headers)
    const valid = {
      app: App.CINEMA,
      sizeBytes: 1n,
      sharedLibrary: true,
      manifestHash: TEST_MANIFEST_HASH,
    }
    for (const req of [
      { ...valid, app: App.UNSPECIFIED },
      { ...valid, sizeBytes: 0n },
      { ...valid, manifestHash: '' },
      { ...valid, manifestHash: 'A'.repeat(64) },
      { ...valid, manifestHash: 'a'.repeat(63) },
    ]) {
      expect(await codeOf(asOwner.prepareUpload(req))).toBe(
        Code.InvalidArgument,
      )
    }
  })
})

describe('CancelUpload', () => {
  it('gives the bytes back, once', async () => {
    const asAdmin = iamClient(app, admin.headers)
    const before = await reserved()
    const { reservationId } = await reserveForHousehold(admin.id, 50n)
    await asAdmin.cancelUpload({ reservationId })
    await asAdmin.cancelUpload({ reservationId })
    expect(await reserved()).toBe(before)
  })

  it("refuses someone else's reservation", async () => {
    const { reservationId } = await reserveForHousehold(admin.id, 5n)
    expect(
      await codeOf(
        iamClient(app, member.headers).cancelUpload({ reservationId }),
      ),
    ).toBe(Code.PermissionDenied)
  })
})

describe('reservation sweeper', () => {
  it('refunds an expired reservation exactly once, then stops cleanly', async () => {
    const { reservationId } = await reserveForHousehold(admin.id, 77n)
    const before = await reserved()
    await database.db
      .update(iamUploadReservations)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(iamUploadReservations.id, reservationId))

    const sweeper = createSweeper(ctx, 5)
    sweeper.start()
    await new Promise((r) => setTimeout(r, 100))
    await sweeper.stop()

    expect(await reserved()).toBe(before - 77n)
    const [row] = await database.db
      .select()
      .from(iamUploadReservations)
      .where(eq(iamUploadReservations.id, reservationId))
    expect(row?.status).toBe('expired')
  })
})
