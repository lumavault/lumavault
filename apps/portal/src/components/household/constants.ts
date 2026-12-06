import { Role } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import type { DataTableFacetedFilterOption } from '@lumavault/ui/data-table'
import { roleLabel } from '@lumavault/ui/household'
import { CrownIcon, ShieldIcon, UserIcon } from 'lucide-react'

/** Shortcut action that jumps to the invite form; the page header button runs it too. */
export const INVITE_MEMBER_ACTION_ID = 'household.invite-member'

/** Row words for the members table counts. */
export const MEMBER_ROW_NOUN = { singular: 'member', plural: 'members' }

/** Row words for the pending invites table counts. */
export const INVITE_ROW_NOUN = { singular: 'invite', plural: 'invites' }

/** Members table columns hidden inline; the maximized view can show them. */
export const MEMBERS_INITIAL_COLUMN_VISIBILITY: Record<string, boolean> = {
  email: false,
}

/** Storage use at or above this percent gets a warning tone before it is over the cap. */
export const NEAR_CAP_PERCENT = 90

/** Seat dots are drawn only up to this member limit; larger limits keep the text alone. */
export const MAX_SEAT_DOTS = 12

/** Pending invites expiring within this many seconds get an Expires soon badge. */
export const INVITE_EXPIRING_SOON_SECONDS = 48 * 60 * 60

// Filter values are strings because the table compares String(accessor value).
const OWNER_OPTION: DataTableFacetedFilterOption = {
  label: roleLabel(Role.OWNER),
  value: String(Role.OWNER),
  icon: CrownIcon,
}
const ADMIN_OPTION: DataTableFacetedFilterOption = {
  label: roleLabel(Role.ADMIN),
  value: String(Role.ADMIN),
  icon: ShieldIcon,
}
const MEMBER_OPTION: DataTableFacetedFilterOption = {
  label: roleLabel(Role.MEMBER),
  value: String(Role.MEMBER),
  icon: UserIcon,
}

/** Role filter choices for household members. */
export const MEMBER_ROLE_FILTER_OPTIONS: readonly DataTableFacetedFilterOption[] =
  [OWNER_OPTION, ADMIN_OPTION, MEMBER_OPTION]

/** Role filter choices for pending invites, which can only be Admin or Member. */
export const INVITE_ROLE_FILTER_OPTIONS: readonly DataTableFacetedFilterOption[] =
  [ADMIN_OPTION, MEMBER_OPTION]
