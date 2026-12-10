import { randomUUID } from 'node:crypto'
import { Code, ConnectError } from '@connectrpc/connect'
import { verifyTicket } from '#/auth/tickets.js'
import { createInstanceSettingsIfMissing } from '#/data/iam/instance-settings/create-instance-settings.js'
import { organization, user } from '#/db/schemas/auth.js'
import {
  iamHouseholds,
  iamInstanceSettings,
  iamObjectClaims,
  iamUploadReservations,
} from '#/db/schemas/iam.js'
import type {
  DiskUsage,
  StorageGateway,
  StoredObject,
  UploadObjectInput,
} from '#/lib/storage-gateway.js'
import type { ModuleContext } from '#/server/modules.js'
import {
  APP_NAMESPACE,
  cancelReservation,
  expireReservations,
  finishUpload,
  getInstanceStorage,
  releaseObject,
  reserveUpload,
  signObjectReadTicket,
} from '#/services/quotas/index.js'
import { createTestContext } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { ROOMY_DISK } from '#test/support/gateway.js'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

/** An in-memory Gateway: tests "commit" objects by adding them here. */
class FakeGateway implements StorageGateway {
  objects = new Map<string, StoredObject>()
  deleted: string[] = []
  /** Null when the Gateway cannot be reached. */
  disk: DiskUsage | null = ROOMY_DISK

  commit(
    app: 'photos' | 'cinema' | 'arcade',
    sizeBytes: bigint,
    createdAt: Date | null = new Date(),
  ): string {
    const id = randomUUID()
    this.objects.set(id, {
      id,
      namespace: APP_NAMESPACE[app],
      sizeBytes,
      sha256Digest: '0'.repeat(64),
      mimeType: '',
      filename: '',
      createdAt,
    })
    return id
  }

  async stat(objectId: string) {
    return this.objects.get(objectId) ?? null
  }

  async readHead(objectId: string) {
    return this.objects.has(objectId) ? new Uint8Array(0) : null
  }

  async upload(input: UploadObjectInput): Promise<StoredObject> {
    const id = randomUUID()
    const stored: StoredObject = {
      id,
      namespace: input.namespace,
      sizeBytes: BigInt(input.bytes.byteLength),
      sha256Digest: '0'.repeat(64),
      mimeType: input.mimeType,
      filename: input.filename,
      createdAt: new Date(),
    }
    this.objects.set(id, stored)
    return stored
  }

  async delete(objectId: string) {
    this.deleted.push(objectId)
    this.objects.delete(objectId)
  }

  async setThumbnail() {}

  async listObjects(): Promise<never> {
    throw new Error('not used')
  }
  async runGarbageCollection() {
    return 0
  }
  async previewGarbageCollection(): Promise<never> {
    throw new Error('not used')
  }
  async getLastGarbageCollection() {
    return undefined
  }
  async getDiskUsage(): Promise<DiskUsage> {
    if (!this.disk) {
      throw new ConnectError('connection refused', Code.Unavailable)
    }
    return this.disk
  }
}

let database: TestDatabase
let ctx: ModuleContext
let gateway: FakeGateway
let userId: string
let householdId: string

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
}

async function usage() {
  const [h] = await database.db
    .select()
    .from(iamHouseholds)
    .where(eq(iamHouseholds.householdId, householdId))
  return { used: h!.usedBytes, reserved: h!.reservedBytes }
}

async function setCap(storageCapBytes: bigint) {
  await database.db
    .update(iamHouseholds)
    .set({ storageCapBytes })
    .where(eq(iamHouseholds.householdId, householdId))
}

const HOUR_MS = 60 * 60 * 1000

const reserve = (sizeBytes: bigint, app: 'photos' | 'cinema' = 'photos') =>
  reserveUpload(ctx, {
    userId,
    app,
    sizeBytes,
    billing: { kind: 'household', householdId },
  })

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  gateway = new FakeGateway()
  ctx = createTestContext(database, { gateway })
  userId = randomUUID()
  await database.db
    .insert(user)
    .values({ id: userId, name: 'Ada', email: 'ada@example.com' })
})

async function createHousehold(): Promise<string> {
  const id = randomUUID()
  await database.db.insert(organization).values({
    id,
    name: 'Home',
    slug: id,
    createdAt: new Date(),
  })
  await database.db.insert(iamHouseholds).values({
    householdId: id,
    storageCapBytes: 1000n,
    enabledApps: ['photos', 'cinema'],
  })
  return id
}

/**
 * Swaps in a Gateway with this disk report, sharing the committed objects. A new Gateway
 * also skips the disk report cache, which is kept per Gateway.
 */
function useDisk(disk: DiskUsage | null) {
  const next = new FakeGateway()
  next.objects = gateway.objects
  next.disk = disk
  gateway = next
  ctx = { ...ctx, gateway }
}

/** Sets the instance limit to the current pool usage plus roomBytes, or clears it. */
async function setInstanceRoom(roomBytes: bigint | null) {
  const limit =
    roomBytes === null
      ? null
      : (await getInstanceStorage(ctx)).poolUsedBytes + roomBytes
  await createInstanceSettingsIfMissing(database.db)
  await database.db
    .update(iamInstanceSettings)
    .set({ storageLimitBytes: limit })
}

/** Bytes promised to uploads that are not on disk yet. */
async function inFlightBytes(): Promise<bigint> {
  const storage = await getInstanceStorage(ctx)
  let total = 0n
  for (const h of storage.households) {
    total += h.reservedBytes
  }
  for (const l of storage.sharedLibraries) {
    total += l.handUploadsInFlightBytes + l.downloadsInFlightBytes
  }
  return total
}

async function messageOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).rawMessage
  }
}

beforeEach(async () => {
  householdId = await createHousehold()
  useDisk(ROOMY_DISK)
  await setInstanceRoom(null)
})

afterAll(async () => {
  await database?.drop()
})

describe('reserve', () => {
  it('holds bytes against the cap and refuses what does not fit', async () => {
    await reserve(600n)
    expect(await usage()).toEqual({ used: 0n, reserved: 600n })
    expect(await codeOf(reserve(401n))).toBe(Code.ResourceExhausted)
    await reserve(400n)
  })

  it('allows exactly as many parallel reservations as fit', async () => {
    const results = await Promise.all(
      Array.from({ length: 25 }, () => codeOf(reserve(100n))),
    )
    expect(results.filter((r) => r === 'ok')).toHaveLength(10)
    expect(results.filter((r) => r === Code.ResourceExhausted)).toHaveLength(15)
    expect(await usage()).toEqual({ used: 0n, reserved: 1000n })
  })

  it('refuses disabled apps', async () => {
    expect(
      await codeOf(
        reserveUpload(ctx, {
          userId,
          app: 'arcade',
          sizeBytes: 1n,
          billing: { kind: 'household', householdId },
        }),
      ),
    ).toBe(Code.FailedPrecondition)
  })

  it('bills nothing for the shared Cinema library, and has none for Photos', async () => {
    const shared = await reserveUpload(ctx, {
      userId,
      app: 'cinema',
      sizeBytes: 10n ** 12n,
      billing: { kind: 'shared' },
    })
    expect(shared.householdId).toBeNull()
    expect(await usage()).toEqual({ used: 0n, reserved: 0n })
    expect(
      await codeOf(
        reserveUpload(ctx, {
          userId,
          app: 'photos',
          sizeBytes: 1n,
          billing: { kind: 'shared' },
        }),
      ),
    ).toBe(Code.InvalidArgument)
  })
})

describe('instance limit and disk', () => {
  it('refuses an upload by its cap, the instance limit, and the disk, and accepts one that fits all three', async () => {
    await setInstanceRoom(300n)
    useDisk({
      ...ROOMY_DISK,
      freeBytes: 50n + (await inFlightBytes()) + 200n,
      reserveBytes: 50n,
    })
    expect(await messageOf(reserve(1001n))).toBe('household storage is full')
    expect(await messageOf(reserve(301n))).toBe('instance storage is full')
    expect(await messageOf(reserve(201n))).toBe('not enough free disk space')
    expect(await codeOf(reserve(201n))).toBe(Code.ResourceExhausted)
    expect(await codeOf(reserve(200n))).toBe('ok')
    expect(await usage()).toEqual({ used: 0n, reserved: 200n })
  })

  it('checks shared uploads against the instance limit too', async () => {
    await setInstanceRoom(100n)
    const shared = (sizeBytes: bigint) =>
      reserveUpload(ctx, {
        userId,
        app: 'arcade',
        sizeBytes,
        billing: { kind: 'shared' },
      })
    expect(await messageOf(shared(101n))).toBe('instance storage is full')
    expect(await codeOf(shared(100n))).toBe('ok')
  })

  it('refuses with Unavailable when the Gateway cannot report its disk', async () => {
    useDisk(null)
    expect(await codeOf(reserve(1n))).toBe(Code.Unavailable)
    expect(await usage()).toEqual({ used: 0n, reserved: 0n })
  })

  it('lets only the parallel reservation that fits succeed across households', async () => {
    const other = await createHousehold()
    await setInstanceRoom(150n)
    const results = await Promise.all(
      [householdId, other].map((id) =>
        codeOf(
          reserveUpload(ctx, {
            userId,
            app: 'photos',
            sizeBytes: 100n,
            billing: { kind: 'household', householdId: id },
          }),
        ),
      ),
    )
    expect(results.filter((r) => r === 'ok')).toHaveLength(1)
    expect(results.filter((r) => r === Code.ResourceExhausted)).toHaveLength(1)
  })

  it('removes a late shared upload when the pool filled up meanwhile', async () => {
    const r = await reserveUpload(ctx, {
      userId,
      app: 'cinema',
      sizeBytes: 100n,
      billing: { kind: 'shared' },
    })
    await expireReservations(ctx, new Date(r.expiresAt.getTime() + 1))
    await setInstanceRoom(99n)
    const objectId = gateway.commit('cinema', 100n)
    expect(
      await messageOf(
        finishUpload(ctx, { userId, reservationId: r.reservationId, objectId }),
      ),
    ).toBe('instance storage is full; the upload was removed')
    expect(gateway.objects.has(objectId)).toBe(false)
  })

  it('charges a late shared upload that still fits', async () => {
    const r = await reserveUpload(ctx, {
      userId,
      app: 'cinema',
      sizeBytes: 100n,
      billing: { kind: 'shared' },
    })
    await expireReservations(ctx, new Date(r.expiresAt.getTime() + 1))
    await setInstanceRoom(100n)
    const objectId = gateway.commit('cinema', 100n)
    expect(
      await finishUpload(ctx, {
        userId,
        reservationId: r.reservationId,
        objectId,
      }),
    ).toEqual({ objectId, householdId: null, bytes: 100n })
  })
})

describe('finish', () => {
  it('bills the real size and refunds the rest of the reservation', async () => {
    const r = await reserve(500n)
    const objectId = gateway.commit('photos', 300n)
    expect(
      await finishUpload(ctx, {
        userId,
        reservationId: r.reservationId,
        objectId,
      }),
    ).toEqual({ objectId, householdId, bytes: 300n })
    expect(await usage()).toEqual({ used: 300n, reserved: 0n })
  })

  it('is safe to repeat with the same object', async () => {
    const r = await reserve(50n)
    const objectId = gateway.commit('photos', 50n)
    await finishUpload(ctx, {
      userId,
      reservationId: r.reservationId,
      objectId,
    })
    await finishUpload(ctx, {
      userId,
      reservationId: r.reservationId,
      objectId,
    })
    expect(await usage()).toEqual({ used: 50n, reserved: 0n })
  })

  it('checks the object exists, matches the app, and fits the reservation', async () => {
    const r = await reserve(100n)
    expect(
      await codeOf(
        finishUpload(ctx, {
          userId,
          reservationId: r.reservationId,
          objectId: 'missing',
        }),
      ),
    ).toBe(Code.NotFound)
    const cinema = gateway.commit('cinema', 10n)
    expect(
      await codeOf(
        finishUpload(ctx, {
          userId,
          reservationId: r.reservationId,
          objectId: cinema,
        }),
      ),
    ).toBe(Code.InvalidArgument)
    const big = gateway.commit('photos', 101n)
    expect(
      await codeOf(
        finishUpload(ctx, {
          userId,
          reservationId: r.reservationId,
          objectId: big,
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        finishUpload(ctx, {
          userId: 'someone-else',
          reservationId: r.reservationId,
          objectId: big,
        }),
      ),
    ).toBe(Code.PermissionDenied)
    expect(
      await codeOf(
        finishUpload(ctx, {
          userId,
          reservationId: 'not-a-uuid',
          objectId: big,
        }),
      ),
    ).toBe(Code.NotFound)
  })

  it('never lets a second reservation claim an object, even when they race', async () => {
    const reservations = await Promise.all(
      Array.from({ length: 5 }, () => reserve(100n)),
    )
    const objectId = gateway.commit('photos', 100n)
    const results = await Promise.all(
      reservations.map((r) =>
        codeOf(
          finishUpload(ctx, {
            userId,
            reservationId: r.reservationId,
            objectId,
          }),
        ),
      ),
    )
    expect(results.filter((c) => c === 'ok')).toHaveLength(1)
    expect(results.filter((c) => c === Code.AlreadyExists)).toHaveLength(4)
    expect((await usage()).used).toBe(100n)
  })

  it('charges a late finish directly after the sweeper refunded it', async () => {
    const r = await reserve(100n)
    await backdate(r.reservationId)
    expect(await expireReservations(ctx)).toBeGreaterThanOrEqual(1)
    expect(await usage()).toEqual({ used: 0n, reserved: 0n })
    const objectId = gateway.commit('photos', 80n)
    await finishUpload(ctx, {
      userId,
      reservationId: r.reservationId,
      objectId,
    })
    expect(await usage()).toEqual({ used: 80n, reserved: 0n })
  })

  it('deletes a late upload that no longer fits, leaving no orphan', async () => {
    const r = await reserve(100n)
    await backdate(r.reservationId)
    await expireReservations(ctx)
    await setCap(50n)
    const objectId = gateway.commit('photos', 80n)
    expect(
      await codeOf(
        finishUpload(ctx, { userId, reservationId: r.reservationId, objectId }),
      ),
    ).toBe(Code.ResourceExhausted)
    expect(gateway.objects.has(objectId)).toBe(false)
    expect(await usage()).toEqual({ used: 0n, reserved: 0n })
  })

  it('refuses and deletes an object committed 37 hours ago, giving back its reservation', async () => {
    const r = await reserve(100n)
    const objectId = gateway.commit(
      'photos',
      80n,
      new Date(Date.now() - 37 * HOUR_MS),
    )
    const finish = () =>
      finishUpload(ctx, { userId, reservationId: r.reservationId, objectId })
    expect(await codeOf(finish())).toBe(Code.FailedPrecondition)
    expect(gateway.objects.has(objectId)).toBe(false)
    expect(await usage()).toEqual({ used: 0n, reserved: 0n })

    const fresh = gateway.commit('photos', 80n)
    expect(
      await messageOf(
        finishUpload(ctx, {
          userId,
          reservationId: r.reservationId,
          objectId: fresh,
        }),
      ),
    ).toBe('reservation was cancelled')
  })

  it('refuses an object with no commit time', async () => {
    const r = await reserve(100n)
    const objectId = gateway.commit('photos', 80n, null)
    expect(
      await messageOf(
        finishUpload(ctx, { userId, reservationId: r.reservationId, objectId }),
      ),
    ).toBe('object has no commit time on the Storage Gateway; upload it again')
    expect(gateway.objects.has(objectId)).toBe(false)
  })

  it('still answers a retry of a finish that claimed the object before the deadline', async () => {
    const r = await reserve(100n)
    const objectId = gateway.commit(
      'photos',
      80n,
      new Date(Date.now() - 35 * HOUR_MS),
    )
    const finish = () =>
      finishUpload(ctx, { userId, reservationId: r.reservationId, objectId })
    const first = await finish()
    gateway.objects.get(objectId)!.createdAt = new Date(
      Date.now() - 37 * HOUR_MS,
    )
    expect(await finish()).toEqual(first)
    expect(gateway.objects.has(objectId)).toBe(true)
    expect(await usage()).toEqual({ used: 80n, reserved: 0n })
  })
})

describe('cancel and release', () => {
  it('cancelling twice refunds once', async () => {
    const r = await reserve(300n)
    await Promise.all(
      [1, 2, 3].map(() =>
        cancelReservation(ctx, { userId, reservationId: r.reservationId }),
      ),
    )
    expect(await usage()).toEqual({ used: 0n, reserved: 0n })
  })

  it('releasing a deleted object refunds exactly once and deletes it from the Gateway', async () => {
    const r = await reserve(200n)
    const objectId = gateway.commit('photos', 200n)
    await finishUpload(ctx, {
      userId,
      reservationId: r.reservationId,
      objectId,
    })
    const results = await Promise.all(
      Array.from({ length: 6 }, () => releaseObject(ctx, objectId)),
    )
    expect(results.map((r) => r.refunded).filter((b) => b > 0n)).toEqual([200n])
    expect(await usage()).toEqual({ used: 0n, reserved: 0n })
    expect(gateway.objects.has(objectId)).toBe(false)
  })
})

describe('cap changes', () => {
  it('a cap lowered below usage blocks new uploads but nothing else', async () => {
    const r = await reserve(500n)
    const objectId = gateway.commit('photos', 500n)
    await finishUpload(ctx, {
      userId,
      reservationId: r.reservationId,
      objectId,
    })
    await setCap(100n)
    expect(await codeOf(reserve(1n))).toBe(Code.ResourceExhausted)
    await releaseObject(ctx, objectId)
    expect(await usage()).toEqual({ used: 0n, reserved: 0n })
  })
})

describe('under concurrent load', () => {
  it('never deadlocks and keeps the books balanced', async () => {
    await setCap(10n ** 9n)
    const reservations = await Promise.all(
      Array.from({ length: 40 }, () => reserve(1000n)),
    )
    await Promise.all(
      reservations.slice(30).map((r) => backdate(r.reservationId)),
    )

    const work = reservations.map((r, i) => {
      if (i % 3 === 0)
        return cancelReservation(ctx, {
          userId,
          reservationId: r.reservationId,
        })
      const objectId = gateway.commit('photos', 600n)
      return finishUpload(ctx, {
        userId,
        reservationId: r.reservationId,
        objectId,
      }).then((f) => (i % 2 === 0 ? releaseObject(ctx, f.objectId) : undefined))
    })
    const sweeps = [
      expireReservations(ctx),
      expireReservations(ctx),
      expireReservations(ctx),
    ]
    const outcomes = await Promise.allSettled([...work, ...sweeps])
    const deadlocks = outcomes.filter(
      (o) => o.status === 'rejected' && /deadlock/i.test(String(o.reason)),
    )
    expect(deadlocks).toEqual([])

    // Used bytes always equal the unreleased claims; reserved bytes equal pending reservations.
    const [claims] = await database.db
      .select({
        total: sql<string>`coalesce(sum(${iamObjectClaims.bytes}), 0)`,
      })
      .from(iamObjectClaims)
      .where(
        sql`${iamObjectClaims.householdId} = ${householdId} and ${iamObjectClaims.releasedAt} is null`,
      )
    const [pending] = await database.db
      .select({
        total: sql<string>`coalesce(sum(${iamUploadReservations.bytes}), 0)`,
      })
      .from(iamUploadReservations)
      .where(
        sql`${iamUploadReservations.householdId} = ${householdId} and ${iamUploadReservations.status} = 'pending'`,
      )
    expect(await usage()).toEqual({
      used: BigInt(claims!.total),
      reserved: BigInt(pending!.total),
    })
  })
})

describe('moving and copying between households', () => {
  async function otherHousehold(cap: bigint): Promise<string> {
    const id = randomUUID()
    await database.db
      .insert(organization)
      .values({ id, name: 'Other', slug: id, createdAt: new Date() })
    await database.db.insert(iamHouseholds).values({
      householdId: id,
      storageCapBytes: cap,
      enabledApps: ['photos'],
    })
    return id
  }

  async function usageOf(id: string) {
    const [h] = await database.db
      .select()
      .from(iamHouseholds)
      .where(eq(iamHouseholds.householdId, id))
    return { used: h!.usedBytes, reserved: h!.reservedBytes }
  }

  async function stored(bytes: bigint): Promise<string> {
    const r = await reserve(bytes)
    const objectId = gateway.commit('photos', bytes)
    await finishUpload(ctx, {
      userId,
      reservationId: r.reservationId,
      objectId,
    })
    return objectId
  }

  it('records who uploaded each object', async () => {
    const objectId = await stored(5n)
    const [claim] = await database.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, objectId))
    expect(claim?.uploadedBy).toBe(userId)
  })
})

describe('read tickets', () => {
  it('are signed only for claimed, unreleased objects', async () => {
    const r = await reserve(10n)
    const objectId = gateway.commit('photos', 10n)
    expect(await codeOf(signObjectReadTicket(ctx, objectId))).toBe(
      Code.NotFound,
    )
    await finishUpload(ctx, {
      userId,
      reservationId: r.reservationId,
      objectId,
    })
    const { ticket } = await signObjectReadTicket(ctx, objectId)
    expect(verifyTicket(ctx.config.ticketSecret, ticket)).toMatchObject({
      kind: 'rd',
      objectId,
    })
    await releaseObject(ctx, objectId)
    expect(await codeOf(signObjectReadTicket(ctx, objectId))).toBe(
      Code.NotFound,
    )
  })
})

async function backdate(reservationId: string) {
  await database.db
    .update(iamUploadReservations)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(iamUploadReservations.id, reservationId))
}
