import { createOrganization } from '#/data/auth/organization/create-organization.js'
import { createAuditEvent } from '#/data/iam/audit-event/create-audit-event.js'
import { getAuditEvents } from '#/data/iam/audit-event/get-audit-event.js'
import { organization, user } from '#/db/schemas/auth.js'
import { createTestContext, signUp } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let database: TestDatabase

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
})

afterAll(async () => {
  await database?.drop()
})

describe('audit events', () => {
  it('keep the row and the email snapshot after the user and household are deleted', async () => {
    const admin = await signUp(createTestContext(database), 'gone@example.com')
    const org = await createOrganization(database.db, {
      name: 'Gone',
      createdAt: new Date(),
    })
    const written = await createAuditEvent(database.db, {
      actorUserId: admin.id,
      actorEmail: admin.email,
      householdId: org.id,
      action: 'member.role_update',
      targetType: 'user',
      targetId: 'someone',
      before: { role: 'member' },
      after: { role: 'admin' },
      ip: '10.0.0.1',
      userAgent: 'test',
    })
    expect(written.requestId).toBeNull()

    await database.db.delete(organization).where(eq(organization.id, org.id))
    await database.db.delete(user).where(eq(user.id, admin.id))

    expect(
      await getAuditEvents(database.db, { action: 'member.role_update' }),
    ).toEqual([
      {
        ...written,
        actorUserId: null,
        householdId: null,
      },
    ])
    expect(
      await getAuditEvents(database.db, { action: 'api_key.create' }),
    ).toEqual([])
  })
})
