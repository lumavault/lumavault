import { allowSignUp } from '#/auth/sign-up-gate.js'
import { module as viewerModule } from '#/routers/iam/viewer.js'
import { createApp } from '#/server/app.js'
import { requestContext } from '#/server/context.js'
import type { ModuleContext } from '#/server/modules.js'
import {
  createTestContext,
  recordingEmail,
  rpcValues,
  signUp,
  TEST_APP_ORIGINS,
} from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const [PORTAL, PHOTOS, CINEMA, ARCADE] = TEST_APP_ORIGINS as [
  string,
  string,
  string,
  string,
]
const PASSWORD = 'correct horse battery'

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
// Sign-in is rate limited per address, so each test gets its own.
let clientIp = ''
let testCount = 0
beforeEach(() => {
  clientIp = `198.51.100.${++testCount}`
})
const email = recordingEmail()

function post(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return app.request(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: PORTAL,
      'x-forwarded-for': clientIp,
      ...headers,
    },
    body: JSON.stringify(body),
  })
}

// Better Auth sets the session as a signed cookie; keep only the name=value pairs.
function cookieFrom(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
}

async function sessionEmail(
  headers: Record<string, string>,
): Promise<string | undefined> {
  const res = await app.request('/api/auth/get-session', { headers })
  const body = (await res.json()) as { user?: { email?: string } } | null
  return body?.user?.email
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database, { email })
  app = createApp(ctx, [viewerModule])
  await signUp(ctx, 'ada@example.com')
})

afterAll(async () => {
  await database?.drop()
})

describe('password sign-in', () => {
  it('sets a session cookie that every web app can use', async () => {
    const res = await post('/api/auth/sign-in/email', {
      email: 'ada@example.com',
      password: PASSWORD,
    })
    expect(res.status).toBe(200)
    const cookie = cookieFrom(res)
    expect(cookie).toMatch(/session_token=/)
    for (const origin of [PORTAL, PHOTOS, CINEMA, ARCADE]) {
      expect(await sessionEmail({ cookie, origin }), origin).toBe(
        'ada@example.com',
      )
    }
  })

  it('keeps sign-ins apart for dev stacks with their own cookie prefix', async () => {
    const slotApp = createApp(
      createTestContext(database, {
        email,
        env: { LUMAVAULT_COOKIE_PREFIX: 'lumavault-slot1' },
      }),
      [viewerModule],
    )
    const signIn = (target: Hono) =>
      target.request('/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: PORTAL,
          'x-forwarded-for': clientIp,
        },
        body: JSON.stringify({ email: 'ada@example.com', password: PASSWORD }),
      })
    const mainCookie = cookieFrom(await signIn(app))
    const slotCookie = cookieFrom(await signIn(slotApp))
    expect(slotCookie).toMatch(/^lumavault-slot1\.session_token=/)

    // A browser on localhost sends both stacks' cookies to each, since cookies ignore the port.
    const cookie = `${mainCookie}; ${slotCookie}`
    expect(await sessionEmail({ cookie, origin: PORTAL })).toBe(
      'ada@example.com',
    )
    const slotSession = async (headers: Record<string, string>) => {
      const res = await slotApp.request('/api/auth/get-session', { headers })
      return (await res.json()) as { user?: { email?: string } } | null
    }
    expect((await slotSession({ cookie, origin: PORTAL }))?.user?.email).toBe(
      'ada@example.com',
    )
    expect(await slotSession({ cookie: mainCookie, origin: PORTAL })).toBeNull()
  })

  it('rejects a wrong password', async () => {
    const res = await post('/api/auth/sign-in/email', {
      email: 'ada@example.com',
      password: 'nope nope nope',
    })
    expect(res.status).toBe(401)
  })
})

describe('bearer tokens', () => {
  it('returns a token Apple apps can send instead of a cookie', async () => {
    const res = await post('/api/auth/sign-in/email', {
      email: 'ada@example.com',
      password: PASSWORD,
    })
    const token = res.headers.get('set-auth-token')
    expect(token).toBeTruthy()
    expect(await sessionEmail({ authorization: `Bearer ${token}` })).toBe(
      'ada@example.com',
    )
    const { viewer } = await requestContext(
      rpcValues(new Headers({ authorization: `Bearer ${token}` })),
      ctx,
    )
    expect(viewer?.email).toBe('ada@example.com')
  })

  it('revokes a bearer session on cookie-less sign-out with no Origin header', async () => {
    const res = await post('/api/auth/sign-in/email', {
      email: 'ada@example.com',
      password: PASSWORD,
    })
    const token = res.headers.get('set-auth-token')
    expect(token).toBeTruthy()

    const signOut = await app.request('/api/auth/sign-out', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: '{}',
    })
    expect(signOut.status).toBe(200)
    expect(
      await sessionEmail({ authorization: `Bearer ${token}` }),
    ).toBeUndefined()
  })
})

describe('magic links', () => {
  it('emails a link through the mailer that signs the user in', async () => {
    email.sent.length = 0
    const res = await post('/api/auth/sign-in/magic-link', {
      email: 'ada@example.com',
      callbackURL: `${PORTAL}/`,
    })
    expect(res.status).toBe(200)
    expect(email.sent).toEqual([
      expect.objectContaining({ kind: 'magic-link', to: 'ada@example.com' }),
    ])

    const link = new URL(email.sent[0]!.url)
    const verify = await app.request(link.pathname + link.search, {
      headers: { origin: PORTAL },
    })
    expect(verify.status).toBe(302)
    expect(await sessionEmail({ cookie: cookieFrom(verify) })).toBe(
      'ada@example.com',
    )
  })
})

describe('passkeys', () => {
  it('serves sign-in options with a fresh challenge', async () => {
    const res = await app.request(
      '/api/auth/passkey/generate-authenticate-options',
      { headers: { origin: PORTAL } },
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { challenge?: string; rpId?: string }
    expect(body.challenge).toBeTruthy()
    expect(body.rpId).toBe('localhost')
  })
})

describe('password reset', () => {
  it('emails a reset link, updates the password, and revokes existing sessions', async () => {
    await signUp(ctx, 'grace@example.com')
    const signInRes = await post('/api/auth/sign-in/email', {
      email: 'grace@example.com',
      password: PASSWORD,
    })
    expect(signInRes.status).toBe(200)
    const oldCookie = cookieFrom(signInRes)

    email.sent.length = 0
    const requestRes = await post('/api/auth/request-password-reset', {
      email: 'grace@example.com',
      redirectTo: `${PORTAL}/reset-password`,
    })
    expect(requestRes.status).toBe(200)
    expect(email.sent).toEqual([
      expect.objectContaining({
        kind: 'reset-password',
        to: 'grace@example.com',
      }),
    ])

    const link = new URL(email.sent[0]!.url)
    const callbackRes = await app.request(link.pathname + link.search, {
      headers: { origin: PORTAL },
    })
    expect(callbackRes.status).toBe(302)
    const redirectLocation = new URL(callbackRes.headers.get('location')!)
    expect(redirectLocation.pathname).toBe('/reset-password')
    const token = redirectLocation.searchParams.get('token')
    expect(token).toBeTruthy()

    const newPassword = 'new correct horse battery'
    const resetRes = await post('/api/auth/reset-password', {
      newPassword,
      token,
    })
    expect(resetRes.status).toBe(200)

    expect(await sessionEmail({ cookie: oldCookie })).toBeUndefined()

    const newSignIn = await post('/api/auth/sign-in/email', {
      email: 'grace@example.com',
      password: newPassword,
    })
    expect(newSignIn.status).toBe(200)
  })
})

describe('set password', () => {
  it('sets an initial password for a magic-link user and rejects a second attempt', async () => {
    email.sent.length = 0
    const magicReq = await post('/api/auth/sign-in/magic-link', {
      email: 'hedy@example.com',
      callbackURL: `${PORTAL}/`,
    })
    expect(magicReq.status).toBe(200)
    const link = new URL(email.sent[0]!.url)
    const verify = await allowSignUp(async () =>
      await app.request(link.pathname + link.search, {
        headers: { origin: PORTAL },
      }),
    )
    expect(verify.status).toBe(302)
    const cookie = cookieFrom(verify)

    const setRes = await post(
      '/api/rpc/lumavault.iam.v1.IamService/SetPassword',
      { newPassword: PASSWORD },
      { cookie },
    )
    expect(setRes.status).toBe(200)

    const signIn = await post('/api/auth/sign-in/email', {
      email: 'hedy@example.com',
      password: PASSWORD,
    })
    expect(signIn.status).toBe(200)

    const secondSet = await post(
      '/api/rpc/lumavault.iam.v1.IamService/SetPassword',
      { newPassword: 'another horse battery' },
      { cookie },
    )
    expect(secondSet.status).toBe(400)
    expect(await secondSet.json()).toMatchObject({
      code: 'failed_precondition',
    })
  })
})
