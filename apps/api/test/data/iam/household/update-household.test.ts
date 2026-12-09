import { randomUUID } from 'node:crypto'
import { getHouseholdById } from '#/data/iam/household/get-household.js'
import {
  settleReservedBytes,
  subtractReservedBytes,
  subtractUsedBytes,
} from '#/data/iam/household/update-household.js'
import { organization } from '#/db/schemas/auth.js'
import { iamHouseholds } from '#/db/schemas/iam.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest'

let database: TestDatabase
let warn: MockInstance<typeof console.warn>

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  warn.mockRestore()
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
    .values({ householdId: id, storageCapBytes: 1000n })
  await database.db
    .update(iamHouseholds)
    .set(usage)
    .where(eq(iamHouseholds.householdId, id))
  return id
}

async function usageOf(id: string) {
  const household = await getHouseholdById(database.db, id)
  return {
    usedBytes: household!.usedBytes,
    reservedBytes: household!.reservedBytes,
  }
}

describe('household refunds', () => {
  it('subtracts a refund that fits without logging', async () => {
    const id = await createHousehold({ usedBytes: 300n, reservedBytes: 200n })

    await subtractUsedBytes(database.db, id, 100n)
    await subtractReservedBytes(database.db, id, 200n)

    expect(await usageOf(id)).toEqual({ usedBytes: 200n, reservedBytes: 0n })
    expect(warn).not.toHaveBeenCalled()
  })

  it('floors a used refund below zero and logs the household and amount', async () => {
    const id = await createHousehold({ usedBytes: 100n, reservedBytes: 50n })

    await subtractUsedBytes(database.db, id, 150n)

    expect(await usageOf(id)).toEqual({ usedBytes: 0n, reservedBytes: 50n })
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'household usage refund below zero',
      {
        householdId: id,
        counter: 'used',
        counterBytes: 100n,
        refundBytes: 150n,
      },
    )
  })

  it('floors a reserved refund below zero and logs the household and amount', async () => {
    const id = await createHousehold({ usedBytes: 0n, reservedBytes: 20n })

    await subtractReservedBytes(database.db, id, 30n)

    expect(await usageOf(id)).toEqual({ usedBytes: 0n, reservedBytes: 0n })
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'household usage refund below zero',
      {
        householdId: id,
        counter: 'reserved',
        counterBytes: 20n,
        refundBytes: 30n,
      },
    )
  })

  it('settles a reservation larger than the hold, billing usage and logging the refund', async () => {
    const id = await createHousehold({ usedBytes: 10n, reservedBytes: 40n })

    await settleReservedBytes(database.db, id, {
      heldBytes: 60n,
      billedBytes: 25n,
    })

    expect(await usageOf(id)).toEqual({ usedBytes: 35n, reservedBytes: 0n })
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'household usage refund below zero',
      {
        householdId: id,
        counter: 'reserved',
        counterBytes: 40n,
        refundBytes: 60n,
      },
    )
  })

  it('does nothing for a household that does not exist', async () => {
    await subtractUsedBytes(database.db, randomUUID(), 10n)

    expect(warn).not.toHaveBeenCalled()
  })
})
