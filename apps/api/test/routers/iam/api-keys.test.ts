import { randomUUID } from 'node:crypto'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import { ApiKeyKind } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { generateApiKey } from '#/auth/api-keys.js'
import { API_KEY_HEADER, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createApiKey } from '#/data/iam/api-key/create-api-key.js'
import { user } from '#/db/schemas/auth.js'
import { iamApiKeys } from '#/db/schemas/iam.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { newApiKeyRow } from '#test/support/api-keys.js'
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
let superAdmin: TestUser
let otherAdmin: TestUser
let member: TestUser

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
}

async function makeSuperAdmin(email: string): Promise<TestUser> {
  const u = await signUp(ctx, email)
  await database.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, u.id))
  return u
}

const withKey = (key: string): Headers => new Headers({ [API_KEY_HEADER]: key })

const inDays = (days: number) =>
  timestampFromDate(new Date(Date.now() + days * 24 * 60 * 60 * 1000))

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
  app = createApp(ctx, await loadModules())
  superAdmin = await makeSuperAdmin('root@example.com')
  otherAdmin = await makeSuperAdmin('second@example.com')
  member = await signUp(ctx, 'member@example.com')
})

afterAll(async () => {
  await database?.drop()
})

describe('access', () => {
  const calls: [
    string,
    (c: ReturnType<typeof iamClient>) => Promise<unknown>,
  ][] = [
    ['CreateApiKey', (c) => c.createApiKey({ name: 'ingest', kind: ApiKeyKind.SUPER_ADMIN })],
    ['ListApiKeys', (c) => c.listApiKeys({})],
    ['RevokeApiKey', (c) => c.revokeApiKey({ apiKeyId: randomUUID() })],
  ]

  it.each(calls)('%s rejects an API key caller', async (_name, call) => {
    const { key, shortId, keyHash } = generateApiKey()
    await createApiKey(
      database.db,
      newApiKeyRow(superAdmin.id, { keyHash, shortId }),
    )
    expect(await codeOf(call(iamClient(app, withKey(key))))).toBe(
      Code.PermissionDenied,
    )
  })

  it.each(calls)(
    '%s rejects a non-Super-Admin session',
    async (_name, call) => {
      expect(await codeOf(call(iamClient(app, member.headers)))).toBe(
        Code.PermissionDenied,
      )
    },
  )

  it.each(calls)('%s rejects a signed-out caller', async (_name, call) => {
    expect(await codeOf(call(iamClient(app)))).toBe(Code.Unauthenticated)
  })
})

describe('CreateApiKey', () => {
  it('returns a key that works on the next RPC and is listed without its secret', async () => {
    const client = iamClient(app, superAdmin.headers)
    const { key } = await client.createApiKey({
      name: '  ingest  ',
      description: 'home server',
      expiresAt: inDays(180),
      kind: ApiKeyKind.SUPER_ADMIN,
    })
    expect(key).toMatch(/^lvk_[0-9a-f]{16}_/)

    const viewer = await iamClient(app, withKey(key)).getViewer({})
    expect(viewer.user?.id).toBe(superAdmin.id)

    const { apiKeys } = await client.listApiKeys({})
    const listed = apiKeys.find((k) => key.startsWith(`lvk_${k.shortId}_`))
    expect(listed).toMatchObject({
      name: 'ingest',
      description: 'home server',
      kind: ApiKeyKind.SUPER_ADMIN,
      owner: {
        id: superAdmin.id,
        email: 'root@example.com',
      },
    })
    expect(listed?.expiresAt).toBeDefined()
    expect(listed?.lastUsedAt).toBeDefined()
  })

  it('stores an empty description and no expiry when they are left out', async () => {
    const { key } = await iamClient(app, superAdmin.headers).createApiKey({
      name: 'forever',
      kind: ApiKeyKind.SUPER_ADMIN,
    })
    const shortId = key.split('_')[1]!
    const [row] = await database.db
      .select()
      .from(iamApiKeys)
      .where(eq(iamApiKeys.shortId, shortId))
    expect(row).toMatchObject({ description: '', expiresAt: null })
  })

  it('creates a downloader key and lists its kind', async () => {
    const client = iamClient(app, superAdmin.headers)
    const { key } = await client.createApiKey({
      name: 'downloader',
      kind: ApiKeyKind.DOWNLOADER,
    })
    const shortId = key.split('_')[1]!
    const [row] = await database.db
      .select()
      .from(iamApiKeys)
      .where(eq(iamApiKeys.shortId, shortId))
    expect(row?.kind).toBe('downloader')

    const { apiKeys } = await client.listApiKeys({})
    expect(apiKeys.find((k) => k.shortId === shortId)?.kind).toBe(
      ApiKeyKind.DOWNLOADER,
    )
  })

  it.each([
    ['a blank name', { name: '   ', kind: ApiKeyKind.SUPER_ADMIN }],
    ['a long name', { name: 'x'.repeat(51), kind: ApiKeyKind.SUPER_ADMIN }],
    [
      'a long description',
      {
        name: 'ok',
        description: 'x'.repeat(501),
        kind: ApiKeyKind.SUPER_ADMIN,
      },
    ],
    [
      'an expiry in the past',
      { name: 'ok', expiresAt: inDays(-1), kind: ApiKeyKind.SUPER_ADMIN },
    ],
    ['no kind', { name: 'ok' }],
  ])('rejects %s', async (_case, req) => {
    expect(
      await codeOf(iamClient(app, superAdmin.headers).createApiKey(req)),
    ).toBe(Code.InvalidArgument)
  })
})

describe('ListApiKeys', () => {
  it('shows every key to every Super-Admin, expired ones included, newest first', async () => {
    const expired = await createApiKey(
      database.db,
      newApiKeyRow(otherAdmin.id, {
        name: 'old',
        expiresAt: new Date(Date.now() - 1000),
      }),
    )
    const { apiKeys } = await iamClient(app, superAdmin.headers).listApiKeys({})
    expect(apiKeys[0]).toMatchObject({
      id: expired.id,
      name: 'old',
      owner: { id: otherAdmin.id, email: 'second@example.com' },
    })
    expect(apiKeys[0]?.lastUsedAt).toBeUndefined()
    const times = apiKeys.map((k) => Number(k.createdAt!.seconds))
    expect(times).toEqual([...times].sort((a, b) => b - a))
  })
})

describe('RevokeApiKey', () => {
  it("revokes another Super-Admin's key so it fails on the next RPC", async () => {
    const { key } = await iamClient(app, otherAdmin.headers).createApiKey({
      name: 'revoke me',
      kind: ApiKeyKind.DOWNLOADER,
    })
    const client = iamClient(app, superAdmin.headers)
    const { apiKeys } = await client.listApiKeys({})
    const target = apiKeys.find((k) => key.startsWith(`lvk_${k.shortId}_`))!

    await client.revokeApiKey({ apiKeyId: target.id })
    expect(
      await codeOf(
        iamClient(app, withKey(key)).cancelUpload({ reservationId: 'x' }),
      ),
    ).toBe(Code.Unauthenticated)
    expect(await codeOf(client.revokeApiKey({ apiKeyId: target.id }))).toBe(
      Code.NotFound,
    )
  })

  it('rejects a malformed ID', async () => {
    expect(
      await codeOf(
        iamClient(app, superAdmin.headers).revokeApiKey({ apiKeyId: 'nope' }),
      ),
    ).toBe(Code.InvalidArgument)
  })
})

describe('audit trail', () => {
  it('audits creating and revoking a key, without its secret', async () => {
    const client = iamClient(app, superAdmin.headers)
    const created = await auditDuring(ctx.db, 'api_key.create', () =>
      client.createApiKey({ name: 'audited', kind: ApiKeyKind.DOWNLOADER }),
    )
    expect(created).toEqual([
      expect.objectContaining({
        actorUserId: superAdmin.id,
        actorEmail: 'root@example.com',
        targetType: 'api_key',
        after: expect.objectContaining({
          name: 'audited',
          ownerId: superAdmin.id,
          kind: 'downloader',
        }),
      }),
    ])
    const keyId = created[0]!.targetId!
    expect(JSON.stringify(created[0])).not.toMatch(/keyHash|key_hash/)

    const revoked = await auditDuring(ctx.db, 'api_key.revoke', async () => {
      await iamClient(app, otherAdmin.headers).revokeApiKey({
        apiKeyId: keyId,
      })
      expect(await codeOf(client.revokeApiKey({ apiKeyId: keyId }))).toBe(
        Code.NotFound,
      )
    })
    expect(revoked).toEqual([
      expect.objectContaining({
        actorUserId: otherAdmin.id,
        targetId: keyId,
        before: expect.objectContaining({ name: 'audited' }),
      }),
    ])
  })
})
