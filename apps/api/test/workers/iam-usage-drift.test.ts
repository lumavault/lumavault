import { randomUUID } from 'node:crypto'
import { organization, user } from '#/db/schemas/auth.js'
import {
  iamHouseholds,
  iamObjectClaims,
  iamUploadReservations,
} from '#/db/schemas/iam.js'
import { loadModules, workerDefinitions } from '#/server/modules.js'
import { SYSTEM_ACTOR } from '#/services/audit/index.js'
import {
  IAM_USAGE_DRIFT_WORKER_ID,
  reportUsageDrift,
} from '#/workers/iam-usage-drift.js'
import { createTestContext } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { captureLogs, type LogCapture } from '#test/support/logs.js'
import { eq } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'

const EXPIRES_AT = new Date('2030-01-01T00:00:00Z')

let database: TestDatabase
let ctx: ReturnType<typeof createTestContext>
let userId: string
let logs: LogCapture

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
  userId = randomUUID()
  await database.db
    .insert(user)
    .values({ id: userId, name: 'Ada', email: 'ada@example.com' })
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  logs = captureLogs()
  await database.db.delete(organization)
  await database.db.delete(iamObjectClaims)
})

afterEach(() => {
  logs.restore()
})

async function createHousehold(usage: {
  usedBytes: bigint
  reservedBytes: bigint
}): Promise<string> {
  const id = randomUUID()
  await database.db
    .insert(organization)
    .values({ id, name: 'Home', slug: id, createdAt: new Date() })
  await database.db
    .insert(iamHouseholds)
    .values({ householdId: id, storageCapBytes: 10_000n })
  await database.db
    .update(iamHouseholds)
    .set(usage)
    .where(eq(iamHouseholds.householdId, id))
  return id
}

async function claim(
  householdId: string | null,
  bytes: bigint,
  released = false,
) {
  await database.db.insert(iamObjectClaims).values({
    objectId: randomUUID(),
    householdId,
    app: 'photos',
    bytes,
    releasedAt: released ? new Date() : null,
  })
}

async function reserve(
  householdId: string,
  bytes: bigint,
  status: 'pending' | 'finished' | 'cancelled' | 'expired' = 'pending',
) {
  await database.db.insert(iamUploadReservations).values({
    householdId,
    userId,
    app: 'photos',
    bytes,
    status,
    expiresAt: EXPIRES_AT,
  })
}

async function usageOf(id: string) {
  const [row] = await database.db
    .select({
      usedBytes: iamHouseholds.usedBytes,
      reservedBytes: iamHouseholds.reservedBytes,
    })
    .from(iamHouseholds)
    .where(eq(iamHouseholds.householdId, id))
  return row
}

describe('reportUsageDrift', () => {
  it('reports nothing when counters match active claims and pending reservations', async () => {
    const id = await createHousehold({ usedBytes: 300n, reservedBytes: 50n })
    await claim(id, 100n)
    await claim(id, 200n)
    await claim(id, 999n, true)
    await claim(null, 5000n)
    await reserve(id, 50n)
    await reserve(id, 70n, 'finished')
    await reserve(id, 80n, 'cancelled')
    await reserve(id, 90n, 'expired')
    await createHousehold({ usedBytes: 0n, reservedBytes: 0n })

    expect(await reportUsageDrift(ctx)).toEqual({ households: 0, counters: 0 })
    expect(logs.lines('warn')).toEqual([])
  })

  it('logs and counts skewed counters and leaves them unchanged', async () => {
    const skewed = await createHousehold({
      usedBytes: 500n,
      reservedBytes: 0n,
    })
    await claim(skewed, 300n)
    await reserve(skewed, 100n)
    const usedOnly = await createHousehold({
      usedBytes: 10n,
      reservedBytes: 0n,
    })
    const fine = await createHousehold({ usedBytes: 40n, reservedBytes: 0n })
    await claim(fine, 40n)

    expect(await reportUsageDrift(ctx)).toEqual({ households: 2, counters: 3 })

    expect(logs.lines('warn')).toContainEqual(
      expect.objectContaining({
        msg: 'household usage drift',
        household_id: skewed,
        counter: 'used',
        counter_bytes: 500,
        expected_bytes: 300,
      }),
    )
    expect(logs.lines('warn')).toContainEqual(
      expect.objectContaining({
        msg: 'household usage drift',
        household_id: skewed,
        counter: 'reserved',
        counter_bytes: 0,
        expected_bytes: 100,
      }),
    )
    expect(logs.lines('warn')).toContainEqual(
      expect.objectContaining({
        msg: 'household usage drift',
        household_id: usedOnly,
        counter: 'used',
        counter_bytes: 10,
        expected_bytes: 0,
      }),
    )
    expect(logs.lines('warn')).toHaveLength(3)
    expect(await usageOf(skewed)).toEqual({
      usedBytes: 500n,
      reservedBytes: 0n,
    })
    expect(await usageOf(usedOnly)).toEqual({
      usedBytes: 10n,
      reservedBytes: 0n,
    })
  })

  it('runs as an hourly worker with a short summary', async () => {
    const worker = workerDefinitions(await loadModules()).find(
      (w) => w.id === IAM_USAGE_DRIFT_WORKER_ID,
    )
    expect(worker?.schedule).toBe('Every 1 hour')
    const run = () =>
      worker!.run(ctx, {
        ignoreGracePeriod: false,
        allowLargeSweep: false,
        actor: SYSTEM_ACTOR,
        trigger: 'manual',
      })

    expect(await run()).toBe('No drift found')

    await createHousehold({ usedBytes: 1n, reservedBytes: 0n })
    expect(await run()).toBe('1 household drifted (1 counter)')

    const other = await createHousehold({ usedBytes: 0n, reservedBytes: 2n })
    await claim(other, 3n)
    expect(await run()).toBe('2 households drifted (3 counters)')
  })
})
