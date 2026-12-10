import type { DescMethod } from '@bufbuild/protobuf'
import {
  API_KEY_KIND_DOWNLOADER,
  API_KEY_KIND_SUPER_ADMIN,
  type ApiKeyKind,
} from '#/iam/constants.js'
import type { Viewer } from '#/server/context.js'

import {
  HOUSEHOLD_ROLES,
  RPC_PERMISSIONS,
  type HouseholdRole,
  type UserRole,
} from './constants.js'
import { downloaderRole, type AccessRole, type Permissions } from './roles.js'

export function isHouseholdRole(role: string): role is HouseholdRole {
  return (HOUSEHOLD_ROLES as readonly string[]).includes(role)
}

// The admin plugin stores a user's roles as one comma-separated string.
export function hasUserRole(
  roles: string | null | undefined,
  role: UserRole,
): boolean {
  return (roles ?? '').split(',').some((r) => r.trim() === role)
}

// A Super-Admin key has no role yet, so its RPC guards alone decide, as for a session.
const API_KEY_ROLES: Record<ApiKeyKind, AccessRole | null> = {
  [API_KEY_KIND_SUPER_ADMIN]: null,
  [API_KEY_KIND_DOWNLOADER]: downloaderRole,
}

/**
 * The access-control role a caller is checked against, or null while only the RPC's guards decide.
 * Only Downloader keys have a role today; sessions get one when fine-grained RBAC lands.
 */
export function callerRole(viewer: Viewer): AccessRole | null {
  return viewer.apiKeyKind ? API_KEY_ROLES[viewer.apiKeyKind] : null
}

// Matched by name, not object identity, so a second copy of the generated code still matches.
const rpcPermissions = new Map(
  RPC_PERMISSIONS.map(([method, permissions]) => [
    rpcName(method),
    permissions,
  ]),
)

function rpcName(method: DescMethod): string {
  return `${method.parent.typeName}/${method.name}`
}

/** The permission an RPC needs, or undefined for an RPC no role may call. */
export function rpcPermission(method: DescMethod): Permissions | undefined {
  return rpcPermissions.get(rpcName(method))
}

/** Whether a role grants what this RPC needs. An RPC without a permission is refused. */
export function roleMayCall(role: AccessRole, method: DescMethod): boolean {
  const needed = rpcPermission(method)
  return needed !== undefined && role.authorize(needed).success
}
