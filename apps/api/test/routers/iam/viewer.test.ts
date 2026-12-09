import { Code, ConnectError } from '@connectrpc/connect'
import { account } from '#/db/schemas/auth.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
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
let person: TestUser

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
  app = createApp(ctx, await loadModules())
  person = await signUp(ctx, 'person@example.com')
  // As if they joined by magic link, with no password yet.
  await database.db.delete(account).where(eq(account.userId, person.id))
})

afterAll(async () => {
  await database?.drop()
})

describe('SetPassword', () => {
  it('audits setting a password, and not a refused second try', async () => {
    const client = iamClient(app, person.headers)
    const rows = await auditDuring(ctx.db, 'user.password_set', async () => {
      await client.setPassword({ newPassword: 'correct horse battery' })
      expect(
        await codeOf(client.setPassword({ newPassword: 'another long one' })),
      ).toBe(Code.FailedPrecondition)
    })
    expect(rows).toEqual([
      expect.objectContaining({
        actorUserId: person.id,
        actorEmail: 'person@example.com',
        targetType: 'user',
        targetId: person.id,
        before: null,
        after: null,
      }),
    ])
  })
})
