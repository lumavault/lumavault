import {
  createAccessControl,
  type Role,
  type RoleAuthorizeRequest,
} from 'better-auth/plugins/access'
import {
  adminAc,
  defaultStatements,
  memberAc,
  ownerAc,
} from 'better-auth/plugins/organization/access'

import {
  HOUSEHOLD_ADMIN_ROLE,
  HOUSEHOLD_MEMBER_ROLE,
  HOUSEHOLD_OWNER_ROLE,
} from './constants.js'

// Every resource and action a role can be granted. Better Auth's organization statements cover
// households; the rest cover what the downloader does with its API key.
const statement = {
  ...defaultStatements,
  downloadJob: ['claim', 'report', 'upload', 'finish', 'fail', 'release'],
  sharedLibraryUpload: ['prepare', 'cancel'],
  subtitleTrack: ['create'],
} as const

/** What an RPC needs, as resources and the actions on each. */
export type Permissions = RoleAuthorizeRequest<typeof statement>
export type AccessRole = Role<
  Record<string, readonly string[]>,
  typeof statement
>

export const householdAccess = createAccessControl(statement)

// Households have three roles, matching Better Auth's own: owner, admin, and member.
// IamService enforces the household rules on top of these, such as one owner per household.
export const householdRoles = {
  [HOUSEHOLD_OWNER_ROLE]: householdAccess.newRole(ownerAc.statements),
  [HOUSEHOLD_ADMIN_ROLE]: householdAccess.newRole(adminAc.statements),
  [HOUSEHOLD_MEMBER_ROLE]: householdAccess.newRole(memberAc.statements),
}

// A Downloader API key works download jobs and stores what it downloads, and nothing else.
export const downloaderRole: AccessRole = householdAccess.newRole({
  downloadJob: ['claim', 'report', 'upload', 'finish', 'fail', 'release'],
  sharedLibraryUpload: ['prepare', 'cancel'],
  subtitleTrack: ['create'],
})
