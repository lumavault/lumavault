import { createApiKey } from '#/data/iam/api-key/create-api-key.js'
import { deleteApiKey } from '#/data/iam/api-key/delete-api-key.js'
import { getApiKeyByHash, getApiKeys } from '#/data/iam/api-key/get-api-key.js'
import type { NewApiKey } from '#/data/iam/api-key/types.js'
import { user } from '#/db/schemas/auth.js'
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

describe('deleteApiKey', () => {
  it('deletes a key and reports whether it existed', async () => {
    const key = await createApiKey(database.db, newKey())
    expect(await deleteApiKey(database.db, key.id)).toBe(true)
    expect(await deleteApiKey(database.db, key.id)).toBe(false)
    expect(await getApiKeys(database.db)).toEqual([])
  })

  it('is false for an ID that is not a UUID', async () => {
    expect(await deleteApiKey(database.db, 'nope')).toBe(false)
  })
})

describe('owner delete', () => {
  it('deletes the owner keys with the owner', async () => {
    const other = await signUp(createTestContext(database), 'gone@example.com')
    const input = newKey({ ownerId: other.id })
    await createApiKey(database.db, input)

    await database.db.delete(user).where(eq(user.id, other.id))
    expect(await getApiKeyByHash(database.db, input.keyHash)).toBeNull()
  })
})
