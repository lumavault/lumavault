import { setTimeout as sleep } from 'node:timers/promises'
import { createClient, type Client } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import pg from 'pg'

import {
  AUTH_PATH,
  LOOPBACK_HOSTS,
  MAGIC_LINK_PATTERN,
  RATE_LIMIT_DEFAULT_WAIT_SECONDS,
  RATE_LIMIT_MAX_WAIT_MS,
  RPC_PATH,
  SETUP_ADMIN,
  SUPER_ADMIN_ROLE,
} from './constants'
import type { SeedContext } from './context'

export type IamClient = Client<typeof IamService>

/** A signed-in person and an IAM client that calls the API as them. */
export interface SeedSession {
  readonly email: string
  readonly iam: IamClient
}

function cookieFrom(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((entry) => entry.split(';')[0] ?? '')
    .filter(Boolean)
    .join('; ')
}

function iamClient(ctx: SeedContext, cookie?: string): IamClient {
  return createClient(
    IamService,
    createConnectTransport({
      baseUrl: `${ctx.apiUrl}${RPC_PATH}`,
      interceptors: [
        (next) => (req) => {
          if (cookie) req.header.set('cookie', cookie)
          return next(req)
        },
      ],
    }),
  )
}

/** Sends a request again after Better Auth's rate limit window, up to a total wait. */
async function retryWhenRateLimited(
  ctx: SeedContext,
  request: () => Promise<Response>,
): Promise<Response> {
  let waitedMs = 0
  for (;;) {
    const res = await request()
    if (res.status !== 429) return res
    const seconds =
      Number(res.headers.get('x-retry-after')) ||
      RATE_LIMIT_DEFAULT_WAIT_SECONDS
    waitedMs += seconds * 1000
    if (waitedMs > RATE_LIMIT_MAX_WAIT_MS) {
      throw new Error('the API kept refusing sign-in links as rate limited')
    }
    ctx.log(`Sign-in is rate limited, waiting ${seconds}s`)
    await sleep(seconds * 1000)
  }
}

/**
 * Signs in by a magic link read from the inbox. Someone with an open invite and no account
 * signs up this way, and a member invite makes them a member at once.
 */
export async function signInByMagicLink(
  ctx: SeedContext,
  email: string,
  name: string,
): Promise<SeedSession> {
  const link = await ctx.mail.expectLink(
    email,
    MAGIC_LINK_PATTERN,
    async () => {
      const res = await retryWhenRateLimited(ctx, () =>
        fetch(`${ctx.apiUrl}${AUTH_PATH}/sign-in/magic-link`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: ctx.portalUrl,
          },
          body: JSON.stringify({ email, name, callbackURL: ctx.portalUrl }),
        }),
      )
      if (!res.ok) {
        throw new Error(
          `sign-in link for ${email} was refused: ${res.status} ${await res.text()}`,
        )
      }
    },
  )
  const res = await retryWhenRateLimited(ctx, () =>
    fetch(link, { redirect: 'manual' }),
  )
  const location = res.headers.get('location') ?? ''
  const error = location
    ? new URL(location, ctx.apiUrl).searchParams.get('error')
    : null
  const cookie = cookieFrom(res.headers)
  if (error || !cookie) {
    throw new Error(
      `sign-in link for ${email} failed: ${error ?? `status ${res.status}`}`,
    )
  }
  return { email, iam: iamClient(ctx, cookie) }
}

async function firstSuperAdminEmail(databaseUrl: string): Promise<string> {
  const client = new pg.Client({ connectionString: databaseUrl })
  await client.connect()
  try {
    // Better Auth stores several roles as one comma-separated value.
    const { rows } = await client.query<{ email: string }>(
      `select email from auth."user"
       where $1 = any(string_to_array(role, ','))
       order by created_at limit 1`,
      [SUPER_ADMIN_ROLE],
    )
    const email = rows[0]?.email
    if (!email) {
      throw new Error('the stack is set up but has no Super-Admin')
    }
    return email
  } finally {
    await client.end()
  }
}

/**
 * Signs in as the Super-Admin. A stack that is not set up yet gets a seed Super-Admin through
 * first-run setup; otherwise the existing one signs in by magic link.
 */
export async function signInSuperAdmin(ctx: SeedContext): Promise<SeedSession> {
  const status = await iamClient(ctx).getSetupStatus({})
  if (!status.needsSetup) {
    const email =
      ctx.adminEmail ?? (await firstSuperAdminEmail(ctx.databaseUrl))
    ctx.log(`Signing in as Super-Admin ${email}`)
    return signInByMagicLink(ctx, email, SETUP_ADMIN.name)
  }

  // The seed Super-Admin's password is in the repo, so it must never claim a real server.
  if (!LOOPBACK_HOSTS.has(new URL(ctx.apiUrl).hostname)) {
    throw new Error(
      `refusing to run first-run setup on ${ctx.apiUrl}; seeds only set up a stack on this machine`,
    )
  }
  if (status.adminEmailRequired && !ctx.adminEmail) {
    throw new Error(
      'this server only accepts its preset admin email for setup; set SEED_ADMIN_EMAIL to it',
    )
  }
  if (status.storageLimitCeilingBytes === undefined) {
    throw new Error('setup needs the Storage Gateway; is it running?')
  }
  const email = ctx.adminEmail ?? SETUP_ADMIN.email
  let cookie = ''
  await iamClient(ctx).completeSetup(
    {
      name: SETUP_ADMIN.name,
      email,
      password: SETUP_ADMIN.password,
      householdName: SETUP_ADMIN.householdName,
      // Free disk space moves between the two calls, so stay well under the ceiling.
      storageLimitBytes: status.storageLimitCeilingBytes / 2n,
    },
    { onHeader: (headers) => (cookie = cookieFrom(headers)) },
  )
  if (!cookie) {
    throw new Error('first-run setup did not sign the seed Super-Admin in')
  }
  ctx.log(`Set up the stack with Super-Admin ${email}`)
  return { email, iam: iamClient(ctx, cookie) }
}
