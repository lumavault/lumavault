import { createApp } from '#/server/app.js'
import type { ModuleContext } from '#/server/modules.js'
import { auditDuring } from '#test/support/audit.js'
import {
  createTestContext,
  recordingEmail,
  signUp,
  TEST_WEB_ORIGIN,
  type TestUser,
} from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const PASSWORD = 'correct horse battery'

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let ada: TestUser
const email = recordingEmail()
// Sign-in is rate limited per address, so each test gets its own.
let clientIp = ''
let testCount = 0

function post(path: string, body: unknown) {
  return app.request(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: TEST_WEB_ORIGIN,
      'x-forwarded-for': clientIp,
      'user-agent': 'AuditTest/1',
    },
    body: JSON.stringify(body),
  })
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database, { email })
  app = createApp(ctx, [])
  ada = await signUp(ctx, 'ada@example.com')
})

beforeEach(() => {
  clientIp = `203.0.113.${++testCount}`
})

afterAll(async () => {
  await database?.drop()
})

describe('sign-in audit', () => {
  it('audits a sign-in with its method, address, and user agent', async () => {
    const rows = await auditDuring(ctx.db, 'auth.sign_in', async () => {
      const res = await post('/api/auth/sign-in/email', {
        email: 'ada@example.com',
        password: PASSWORD,
      })
      expect(res.status).toBe(200)
    })
    expect(rows).toEqual([
      expect.objectContaining({
        actorUserId: ada.id,
        actorEmail: 'ada@example.com',
        targetId: ada.id,
        ip: clientIp,
        userAgent: 'AuditTest/1',
        after: { method: '/sign-in/email' },
      }),
    ])
  })

  it('audits failed sign-ins, for known and unknown emails, and makes no sign-in row', async () => {
    const signIns = await auditDuring(ctx.db, 'auth.sign_in', async () => {
      const failed = await auditDuring(
        ctx.db,
        'auth.sign_in_failed',
        async () => {
          for (const address of ['Ada@Example.com', 'nobody@example.com']) {
            const res = await post('/api/auth/sign-in/email', {
              email: address,
              password: 'not the right password',
            })
            expect(res.status).toBe(401)
          }
        },
      )
      expect(failed).toEqual([
        expect.objectContaining({
          actorUserId: ada.id,
          actorEmail: 'ada@example.com',
          ip: clientIp,
        }),
        expect.objectContaining({
          actorUserId: null,
          actorEmail: 'nobody@example.com',
          ip: clientIp,
        }),
      ])
    })
    expect(signIns).toEqual([])
  })

  it('audits a magic-link request', async () => {
    const rows = await auditDuring(
      ctx.db,
      'auth.magic_link_request',
      async () => {
        const res = await post('/api/auth/sign-in/magic-link', {
          email: 'ada@example.com',
        })
        expect(res.status).toBe(200)
      },
    )
    expect(rows).toEqual([
      expect.objectContaining({
        actorUserId: ada.id,
        actorEmail: 'ada@example.com',
        after: { method: '/sign-in/magic-link' },
      }),
    ])
  })

  it('audits a password reset request and the reset itself', async () => {
    email.sent.length = 0
    const requested = await auditDuring(
      ctx.db,
      'auth.password_reset_request',
      async () => {
        await post('/api/auth/request-password-reset', {
          email: 'ada@example.com',
          redirectTo: `${TEST_WEB_ORIGIN}/reset-password`,
        })
      },
    )
    expect(requested).toEqual([
      expect.objectContaining({ actorUserId: ada.id, ip: clientIp }),
    ])

    const link = new URL(email.sent[0]!.url)
    const callback = await app.request(link.pathname + link.search, {
      headers: { origin: TEST_WEB_ORIGIN },
    })
    const token = new URL(callback.headers.get('location')!).searchParams.get(
      'token',
    )
    const reset = await auditDuring(ctx.db, 'auth.password_reset', async () => {
      const bad = await post('/api/auth/reset-password', {
        newPassword: 'new correct horse battery',
        token: 'not-a-token',
      })
      expect(bad.status).toBe(400)
      const res = await post('/api/auth/reset-password', {
        newPassword: 'new correct horse battery',
        token,
      })
      expect(res.status).toBe(200)
    })
    expect(reset).toEqual([
      expect.objectContaining({
        actorUserId: ada.id,
        actorEmail: 'ada@example.com',
        targetId: ada.id,
        ip: clientIp,
      }),
    ])
  })
})
