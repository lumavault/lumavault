import {
  Code,
  ConnectError,
  createContextKey,
  type ContextValues,
  type Interceptor,
} from '@connectrpc/connect'
import { authenticateApiKey } from '#/auth/api-keys.js'
import { API_KEY_HEADER, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { callerRole, hasUserRole, roleMayCall } from '#/auth/role-checks.js'
import { getHouseholdByUserId } from '#/data/iam/household/get-household.js'
import type { HouseholdMembership } from '#/data/iam/household/types.js'
import { API_KEY_KIND_DOWNLOADER, type ApiKeyKind } from '#/iam/constants.js'
import { addRequestLogFields } from '#/lib/logger.js'

import type { ModuleContext } from './modules.js'
import { adoptDownloaderRequestId } from './request-log.js'
import { requestKey } from './request.js'

export interface Viewer {
  userId: string
  name: string
  email: string
  isSuperAdmin: boolean
  authMethod: 'session' | 'api-key'
  /** Null for a session. */
  apiKeyKind: ApiKeyKind | null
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
  if (viewer.apiKeyKind === API_KEY_KIND_DOWNLOADER) {
    adoptDownloaderRequestId(request.headers)
  }
  const household = await getHouseholdByUserId(ctx.db, viewer.userId)
  addRequestLogFields({
    user_id: viewer.userId,
    household_id: household?.householdId ?? null,
  })
  return { viewer, household }
}

// A request that sends an API key is judged by the key alone, so a bad key never falls back to
// a session that happens to ride along.
async function resolveViewer(
  headers: Headers,
  ctx: ModuleContext,
): Promise<Viewer | null> {
  const apiKey = headers.get(API_KEY_HEADER)
  if (apiKey !== null) {
    const { owner, kind } = await authenticateApiKey(
      ctx.db,
      apiKey,
      new Date(),
    )
    // A Downloader key passes Super-Admin guards too; limitApiKeys holds it to its role.
    return {
      userId: owner.id,
      name: owner.name,
      email: owner.email,
      isSuperAdmin: true,
      authMethod: 'api-key',
      apiKeyKind: kind,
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
    apiKeyKind: null,
  }
}

/**
 * Refuses an RPC the caller's access-control role does not grant, before the handler runs. It
 * runs on every RPC, public ones included, so a limited key never reaches anything else.
 */
export function limitApiKeys(ctx: ModuleContext): Interceptor {
  return (next) => async (req) => {
    // Only API keys carry roles today, so sessions skip the lookup until they get roles too.
    if (req.header.has(API_KEY_HEADER)) {
      const { viewer } = await requestContext(req.contextValues, ctx)
      const role = viewer && callerRole(viewer)
      if (role && !roleMayCall(role, req.method)) {
        throw new ConnectError(
          'this API key may not call this RPC',
          Code.PermissionDenied,
        )
      }
    }
    return next(req)
  }
}
