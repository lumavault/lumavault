import { createContextKey, type ContextValues } from '@connectrpc/connect'
import { authenticateApiKey } from '#/auth/api-keys.js'
import { API_KEY_HEADER, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { hasUserRole } from '#/auth/role-checks.js'
import { getHouseholdByUserId } from '#/data/iam/household/get-household.js'
import type { HouseholdMembership } from '#/data/iam/household/types.js'

import type { ModuleContext } from './modules.js'
import { requestKey } from './request.js'

export interface Viewer {
  userId: string
  name: string
  email: string
  isSuperAdmin: boolean
  authMethod: 'session' | 'api-key'
}

export interface RequestContext {
  viewer: Viewer | null
  /** Null when signed out, or when the viewer belongs to no household. */
  household: HouseholdMembership | null
}

// Each RPC resolves its context at most once, even when several guards ask for it.
const resolvedKey = createContextKey<Promise<RequestContext> | undefined>(
  undefined,
  {
    description: 'resolved request context',
  },
)

/** Who is calling, from the API key, session cookie, or bearer token on the request. */
export function requestContext(
  values: ContextValues,
  ctx: ModuleContext,
): Promise<RequestContext> {
  let resolved = values.get(resolvedKey)
  if (!resolved) {
    resolved = resolve(values, ctx)
    values.set(resolvedKey, resolved)
  }
  return resolved
}

async function resolve(
  values: ContextValues,
  ctx: ModuleContext,
): Promise<RequestContext> {
  const request = values.get(requestKey)
  if (!request) {
    return { viewer: null, household: null }
  }
  const viewer = await resolveViewer(request.headers, ctx)
  if (!viewer) {
    return { viewer: null, household: null }
  }
  return {
    viewer,
    household: await getHouseholdByUserId(ctx.db, viewer.userId),
  }
}

// A request that sends an API key is judged by the key alone, so a bad key never falls back to
// a session that happens to ride along.
async function resolveViewer(
  headers: Headers,
  ctx: ModuleContext,
): Promise<Viewer | null> {
  const apiKey = headers.get(API_KEY_HEADER)
  if (apiKey !== null) {
    const owner = await authenticateApiKey(ctx.db, apiKey, new Date())
    return {
      userId: owner.id,
      name: owner.name,
      email: owner.email,
      isSuperAdmin: true,
      authMethod: 'api-key',
    }
  }
  const session = await ctx.auth.api.getSession({ headers })
  if (!session) {
    return null
  }
  return {
    userId: session.user.id,
    name: session.user.name,
    email: session.user.email,
    isSuperAdmin: hasUserRole(session.user.role, SUPER_ADMIN_ROLE),
    authMethod: 'session',
  }
}
