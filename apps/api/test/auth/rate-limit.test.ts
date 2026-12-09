import { createApp } from '#/server/app.js'
import {
  createTestContext,
  recordingEmail,
  signUp,
  TEST_WEB_ORIGIN,
} from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let database: TestDatabase
let app: Hono
const email = recordingEmail()

// Each test sends from its own documentation address so buckets never overlap.
function post(app: Hono, ip: string, path: string, body: unknown) {
  return app.request(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: TEST_WEB_ORIGIN,
      'x-forwarded-for': ip,
    },
    body: JSON.stringify(body),
  })
}

function wrongPassword(app: Hono, ip: string) {
  return post(app, ip, '/api/auth/sign-in/email', {
    email: 'ada@example.com',
    password: 'not the right password',
  })
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  const ctx = createTestContext(database, { email })
  app = createApp(ctx, [])
  await signUp(ctx, 'ada@example.com')
})

afterAll(async () => {
  await database?.drop()
})

describe('sign-in rate limit', () => {
  it('refuses a fourth password attempt from one address, even with the right password', async () => {
    const ip = '203.0.113.1'
    for (let i = 0; i < 3; i++) {
      expect((await wrongPassword(app, ip)).status).toBe(401)
    }
    const blocked = await post(app, ip, '/api/auth/sign-in/email', {
      email: 'ada@example.com',
      password: 'correct horse battery',
    })
    expect(blocked.status).toBe(429)

    const otherAddress = await wrongPassword(app, '203.0.113.2')
    expect(otherAddress.status).toBe(401)
  })

  it('keeps refusing after the API restarts', async () => {
    const ip = '203.0.113.3'
    for (let i = 0; i < 3; i++) {
      expect((await wrongPassword(app, ip)).status).toBe(401)
    }
    const restarted = createApp(createTestContext(database, { email }), [])
    expect((await wrongPassword(restarted, ip)).status).toBe(429)
  })
})

describe('magic-link rate limit', () => {
  it('refuses a sixth magic-link request from one address and sends no email for it', async () => {
    const ip = '203.0.113.4'
    email.sent.length = 0
    const request = () =>
      post(app, ip, '/api/auth/sign-in/magic-link', {
        email: 'ada@example.com',
        callbackURL: `${TEST_WEB_ORIGIN}/`,
      })
    for (let i = 0; i < 5; i++) {
      expect((await request()).status).toBe(200)
    }
    expect((await request()).status).toBe(429)
    expect(email.sent).toHaveLength(5)
  })
})

describe('password-reset rate limit', () => {
  it('refuses a fourth reset request from one address and sends no email for it', async () => {
    const ip = '203.0.113.5'
    email.sent.length = 0
    const request = () =>
      post(app, ip, '/api/auth/request-password-reset', {
        email: 'ada@example.com',
        redirectTo: `${TEST_WEB_ORIGIN}/reset-password`,
      })
    for (let i = 0; i < 3; i++) {
      expect((await request()).status).toBe(200)
    }
    expect((await request()).status).toBe(429)
    expect(email.sent).toHaveLength(3)
  })
})
