import { Code, ConnectError } from '@connectrpc/connect'
import { generateApiKey } from '#/auth/api-keys.js'
import {
  API_KEY_HEADER,
  DEFAULT_USER_ROLE,
  SUPER_ADMIN_ROLE,
} from '#/auth/constants.js'
import { createApiKey } from '#/data/iam/api-key/create-api-key.js'
import type { ApiKey } from '#/data/iam/api-key/types.js'
import { user } from '#/db/schemas/auth.js'
import { iamApiKeys } from '#/db/schemas/iam.js'
import { hashSecret } from '#/lib/secrets.js'
import { createApp } from '#/server/app.js'
import { requestContext } from '#/server/context.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { newApiKeyRow } from '#test/support/api-keys.js'
import {
  createTestContext,
  rpcValues,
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
let superAdmin: TestUser

async function errorOf(promise: Promise<unknown>): Promise<ConnectError> {
  try {
    await promise
  } catch (err) {
    return ConnectError.from(err)
  }
  throw new Error('expected the call to fail')
}

async function makeSuperAdmin(email: string): Promise<TestUser> {
  const u = await signUp(ctx, email)
  await database.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, u.id))
  return u
}

/** Stores a fresh key for ownerId and returns the full key with its row. */
async function storeKey(
  ownerId: string,
  expiresAt: Date | null = null,
): Promise<{ key: string; row: ApiKey }> {
  const { key, shortId, keyHash } = generateApiKey()
  const row = await createApiKey(
    database.db,
    newApiKeyRow(ownerId, { keyHash, shortId, expiresAt }),
  )
  return { key, row }
}

const withKey = (key: string, headers = new Headers()): Headers => {
  const out = new Headers(headers)
  out.set(API_KEY_HEADER, key)
  return out
}

const listHouseholds = (headers: Headers) =>
  iamClient(app, headers).listHouseholds({})

async function lastUsedAt(id: string): Promise<Date | null> {
  const [row] = await database.db
    .select({ lastUsedAt: iamApiKeys.lastUsedAt })
    .from(iamApiKeys)
    .where(eq(iamApiKeys.id, id))
  return row!.lastUsedAt
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
  app = createApp(ctx, await loadModules())
  superAdmin = await makeSuperAdmin('root@example.com')
})

afterAll(async () => {
  await database?.drop()
})

describe('generateApiKey', () => {
  it('makes a prefixed key whose hash is stored, not the key', () => {
    const { key, shortId, keyHash } = generateApiKey()
    expect(shortId).toMatch(/^[0-9a-f]{16}$/)
    expect(key.startsWith(`lvk_${shortId}_`)).toBe(true)
    expect(key.length).toBeGreaterThan(`lvk_${shortId}_`.length + 40)
    expect(keyHash).toBe(hashSecret(key))
    expect(generateApiKey().key).not.toBe(key)
  })
})

describe('API key sign-in', () => {
  it('lets a valid key call a Super-Admin RPC as its owner', async () => {
    const { key } = await storeKey(superAdmin.id)
    await expect(listHouseholds(withKey(key))).resolves.toBeDefined()

    const { viewer } = await requestContext(rpcValues(withKey(key)), ctx)
    expect(viewer).toMatchObject({
      userId: superAdmin.id,
      email: 'root@example.com',
      isSuperAdmin: true,
      authMethod: 'api-key',
    })
  })

  it('marks session callers as sessions', async () => {
    const { viewer } = await requestContext(
      rpcValues(superAdmin.headers),
      ctx,
    )
    expect(viewer?.authMethod).toBe('session')
  })

  it('accepts a key that has not expired yet', async () => {
    const { key } = await storeKey(
      superAdmin.id,
      new Date(Date.now() + 60_000),
    )
    await expect(listHouseholds(withKey(key))).resolves.toBeDefined()
  })

  it('rejects an unknown key', async () => {
    const err = await errorOf(listHouseholds(withKey(generateApiKey().key)))
    expect(err.code).toBe(Code.Unauthenticated)
    expect(err.rawMessage).toBe('unknown API key')
  })

  it('rejects an expired key', async () => {
    const { key } = await storeKey(superAdmin.id, new Date(Date.now() - 1000))
    const err = await errorOf(listHouseholds(withKey(key)))
    expect(err.code).toBe(Code.Unauthenticated)
    expect(err.rawMessage).toBe('API key expired')
  })

  it('rejects a key whose owner was deleted', async () => {
    const gone = await makeSuperAdmin('gone@example.com')
    const { key } = await storeKey(gone.id)
    await database.db.delete(user).where(eq(user.id, gone.id))
    const err = await errorOf(listHouseholds(withKey(key)))
    expect(err.code).toBe(Code.Unauthenticated)
    expect(err.rawMessage).toBe('unknown API key')
  })

  it('rejects a key whose owner is banned, until the ban runs out', async () => {
    const banned = await makeSuperAdmin('banned@example.com')
    const { key } = await storeKey(banned.id)
    const ban = (banExpires: Date | null) =>
      database.db
        .update(user)
        .set({ banned: true, banExpires })
        .where(eq(user.id, banned.id))

    await ban(null)
    const forever = await errorOf(listHouseholds(withKey(key)))
    expect(forever.code).toBe(Code.Unauthenticated)
    expect(forever.rawMessage).toBe('API key owner is banned')

    await ban(new Date(Date.now() + 60_000))
    expect((await errorOf(listHouseholds(withKey(key)))).rawMessage).toBe(
      'API key owner is banned',
    )

    await ban(new Date(Date.now() - 1000))
    await expect(listHouseholds(withKey(key))).resolves.toBeDefined()
  })

  it('rejects a key whose owner is no longer a Super-Admin', async () => {
    const demoted = await makeSuperAdmin('demoted@example.com')
    const { key } = await storeKey(demoted.id)
    await database.db
      .update(user)
      .set({ role: DEFAULT_USER_ROLE })
      .where(eq(user.id, demoted.id))
    const err = await errorOf(listHouseholds(withKey(key)))
    expect(err.code).toBe(Code.Unauthenticated)
    expect(err.rawMessage).toBe('API key owner is not a Super-Admin')
  })

  it('never falls back to a session sent with a bad key', async () => {
    const headers = withKey(generateApiKey().key, superAdmin.headers)
    expect((await errorOf(listHouseholds(headers))).code).toBe(
      Code.Unauthenticated,
    )
  })

  it('records last use at most once a minute', async () => {
    const { key, row } = await storeKey(superAdmin.id)
    expect(await lastUsedAt(row.id)).toBeNull()

    await listHouseholds(withKey(key))
    const first = await lastUsedAt(row.id)
    expect(first).not.toBeNull()

    await listHouseholds(withKey(key))
    expect(await lastUsedAt(row.id)).toEqual(first)

    const stale = new Date(Date.now() - 2 * 60_000)
    await database.db
      .update(iamApiKeys)
      .set({ lastUsedAt: stale })
      .where(eq(iamApiKeys.id, row.id))
    await listHouseholds(withKey(key))
    expect((await lastUsedAt(row.id))!.getTime()).toBeGreaterThan(
      stale.getTime(),
    )
  })
})

describe('session-only RPCs', () => {
  it('a key cannot approve a TV pairing', async () => {
    const { key } = await storeKey(superAdmin.id)
    const err = await errorOf(
      iamClient(app, withKey(key)).approvePairing({ code: 'ABCDEF' }),
    )
    expect(err.code).toBe(Code.PermissionDenied)
    expect(err.rawMessage).toBe('requires a signed-in session')
  })

  it('a key cannot set a password', async () => {
    const { key } = await storeKey(superAdmin.id)
    const err = await errorOf(
      iamClient(app, withKey(key)).setPassword({
        newPassword: 'a much longer password',
      }),
    )
    expect(err.code).toBe(Code.PermissionDenied)
    expect(err.rawMessage).toBe('requires a signed-in session')
  })
})
