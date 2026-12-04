import { randomBytes } from 'node:crypto'
import { createApiKey } from '#/data/iam/api-key/create-api-key.js'
import { getApiKeyByHash, getApiKeys } from '#/data/iam/api-key/get-api-key.js'
import type { NewApiKey } from '#/data/iam/api-key/types.js'
import { iamApiKeys } from '#/db/schemas/iam.js'
import { hashSecret } from '#/lib/secrets.js'
import { newApiKeyRow } from '#test/support/api-keys.js'
import { createTestContext, signUp } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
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

describe('createApiKey and getApiKeyByHash', () => {
  it('finds a stored key by its hash, with its owner', async () => {
    const input = newKey({ description: 'cinema ingest box' })
    const created = await createApiKey(database.db, input)

    const found = await getApiKeyByHash(database.db, input.keyHash)
    expect(found?.apiKey).toEqual(created)
    expect(found?.owner).toMatchObject({
      id: ownerId,
      email: 'admin@example.com',
      banned: false,
      banExpires: null,
    })
  })

  it('is null for an unknown hash', async () => {
    await createApiKey(database.db, newKey())
    expect(
      await getApiKeyByHash(database.db, hashSecret('not a key')),
    ).toBeNull()
  })

  it('rejects a hash that is not lowercase hex SHA-256', async () => {
    await expect(
      createApiKey(database.db, newKey({ keyHash: 'plaintext' })),
    ).rejects.toThrow()
  })

  it('rejects a duplicate short id', async () => {
    const shortId = randomBytes(8).toString('hex')
    await createApiKey(database.db, newKey({ shortId }))
    await expect(
      createApiKey(database.db, newKey({ shortId })),
    ).rejects.toThrow()
  })
})

describe('getApiKeys', () => {
  it('lists every key newest first, expired included, without hashes', async () => {
    const expired = await createApiKey(
      database.db,
      newKey({ name: 'old', expiresAt: new Date(Date.now() - 1000) }),
    )
    const fresh = await createApiKey(database.db, newKey({ name: 'new' }))

    const listed = await getApiKeys(database.db)
    expect(listed.map((k) => k.apiKey.id)).toEqual([fresh.id, expired.id])
    expect(listed[0]!.owner).toEqual({
      id: ownerId,
      name: expect.any(String),
      email: 'admin@example.com',
    })
    expect(listed[0]!.apiKey).not.toHaveProperty('keyHash')
  })
})
