import { createApiKey } from '#/data/iam/api-key/create-api-key.js'
import type { NewApiKey } from '#/data/iam/api-key/types.js'
import { touchApiKeyLastUsed } from '#/data/iam/api-key/update-api-key.js'
import { iamApiKeys } from '#/db/schemas/iam.js'
import { newApiKeyRow } from '#test/support/api-keys.js'
import { createTestContext, signUp } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
let ownerId: string

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ownerId = (await signUp(createTestContext(database), 'admin@example.com')).id
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await database.db.delete(iamApiKeys)
})

function newKey(overrides: Partial<NewApiKey> = {}): NewApiKey {
  return newApiKeyRow(ownerId, overrides)
}

describe('touchApiKeyLastUsed', () => {
  it('sets last used once, then skips until it is stale', async () => {
    const key = await createApiKey(database.db, newKey())
    const first = new Date('2026-12-01T00:00:00Z')
    const soon = new Date('2026-12-01T00:00:30Z')
    const later = new Date('2026-12-01T00:02:00Z')
    const minute = 60_000

    await touchApiKeyLastUsed(
      database.db,
      key.id,
      first,
      new Date(first.getTime() - minute),
    )
    await touchApiKeyLastUsed(
      database.db,
      key.id,
      soon,
      new Date(soon.getTime() - minute),
    )
    expect(await lastUsed(key.id)).toEqual(first)

    await touchApiKeyLastUsed(
      database.db,
      key.id,
      later,
      new Date(later.getTime() - minute),
    )
    expect(await lastUsed(key.id)).toEqual(later)
  })
})

async function lastUsed(apiKeyId: string): Promise<Date | null> {
  const [row] = await database.db
    .select({ lastUsedAt: iamApiKeys.lastUsedAt })
    .from(iamApiKeys)
    .where(eq(iamApiKeys.id, apiKeyId))
  return row?.lastUsedAt ?? null
}
