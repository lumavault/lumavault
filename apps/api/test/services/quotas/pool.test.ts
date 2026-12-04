import { randomUUID } from 'node:crypto'
import { organization, user } from '#/db/schemas/auth.js'
import {
  iamHouseholds,
  iamObjectClaims,
  iamUploadReservations,
} from '#/db/schemas/iam.js'
import type { IamApp } from '#/iam/constants.js'
import {
  getInstanceLimitCeilingBytes,
  getPoolUsedBytes,
} from '#/services/quotas/index.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let database: TestDatabase
let userId: string

const inFlight = (app: IamApp, bytes: bigint) => ({
  app,
  sharedLibraryInFlightBytes: async () => bytes,
})

async function addHousehold(usedBytes: bigint, reservedBytes: bigint) {
  const householdId = randomUUID()
  await database.db.insert(organization).values({
    id: householdId,
    name: 'Home',
    slug: householdId,
    createdAt: new Date(),
  })
  await database.db
    .insert(iamHouseholds)
    .values({ householdId, storageCapBytes: 10_000n, usedBytes, reservedBytes })
  return householdId
}

async function addClaim(
  app: IamApp,
  bytes: bigint,
  householdId: string | null = null,
  releasedAt: Date | null = null,
) {
  await database.db.insert(iamObjectClaims).values({
    objectId: randomUUID(),
    app,
    bytes,
    householdId,
    releasedAt,
  })
}

async function addReservation(
  app: IamApp,
  bytes: bigint,
  status: 'pending' | 'finished' = 'pending',
) {
  await database.db.insert(iamUploadReservations).values({
    userId,
    app,
    bytes,
    status,
    expiresAt: new Date(Date.now() + 60_000),
  })
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  userId = randomUUID()
  await database.db
    .insert(user)
    .values({ id: userId, name: 'Ada', email: 'ada@example.com' })
})

afterAll(async () => {
  await database?.drop()
})

describe('getPoolUsedBytes', () => {
  it('is zero on an empty instance', async () => {
    expect(
      await getPoolUsedBytes({ db: database.db, apps: [] }, database.db),
    ).toBe(0n)
  })

  it('sums households, every shared library, and downloads in flight', async () => {
    const householdId = await addHousehold(100n, 20n)
    await addHousehold(5n, 0n)
    // Household objects are already in the household's used bytes.
    await addClaim('photos', 50n, householdId)
    await addClaim('cinema', 1000n)
    await addClaim('cinema', 7n, null, new Date())
    await addClaim('arcade', 300n)
    await addReservation('cinema', 40n)
    await addReservation('cinema', 999n, 'finished')
    await addReservation('arcade', 6n)

    const apps = [
      inFlight('cinema', 2000n),
      // Photos has no shared library, so its hook never counts.
      inFlight('photos', 99_999n),
    ]
    expect(await getPoolUsedBytes({ db: database.db, apps }, database.db)).toBe(
      100n + 20n + 5n + (1000n + 40n + 2000n) + (300n + 6n),
    )
  })
})

describe('getInstanceLimitCeilingBytes', () => {
  it('adds free space when there is no reserve', () => {
    expect(
      getInstanceLimitCeilingBytes(500n, {
        freeBytes: 1000n,
        reserveBytes: 0n,
      }),
    ).toBe(1500n)
  })

  it('keeps the reserve back', () => {
    expect(
      getInstanceLimitCeilingBytes(500n, {
        freeBytes: 1000n,
        reserveBytes: 300n,
      }),
    ).toBe(1200n)
  })

  it('never drops below pool usage when the reserve exceeds free space', () => {
    expect(
      getInstanceLimitCeilingBytes(500n, {
        freeBytes: 100n,
        reserveBytes: 300n,
      }),
    ).toBe(500n)
  })
})
