import { App, Role } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'

import {
  SEED_HOUSEHOLD_MEMBER_LIMIT,
  SEED_HOUSEHOLD_NAME,
  SEED_HOUSEHOLD_STORAGE_CAP_BYTES,
  SEED_MEMBER,
  SEED_OWNER,
} from './constants'
import type { SeedContext } from './context'
import {
  signInByMagicLink,
  signInSuperAdmin,
  type IamClient,
  type SeedSession,
} from './session'

async function findHouseholdIdByOwner(
  admin: IamClient,
  ownerEmail: string,
): Promise<string | undefined> {
  let pageToken = ''
  do {
    const page = await admin.listHouseholds({ pageToken })
    const match = page.households.find((h) => h.owner?.email === ownerEmail)
    if (match?.household) return match.household.id
    pageToken = page.nextPageToken
  } while (pageToken)
  return undefined
}

/** Signs the owner in, creating their household from a Super-Admin invite when it is missing. */
async function ensureHousehold(
  ctx: SeedContext,
): Promise<{ owner: SeedSession; householdId: string }> {
  const admin = await signInSuperAdmin(ctx)
  const existingId = await findHouseholdIdByOwner(admin.iam, SEED_OWNER.email)
  if (existingId) {
    ctx.log(`${SEED_HOUSEHOLD_NAME} already exists`)
    const owner = await signInByMagicLink(
      ctx,
      SEED_OWNER.email,
      SEED_OWNER.name,
    )
    return { owner, householdId: existingId }
  }

  // Sending a household invite again replaces any open one, so a half-finished run starts over.
  const { invite, inviteUrl } = await admin.iam.createHouseholdInvite({
    email: SEED_OWNER.email,
    allowance: {
      storageCapBytes: SEED_HOUSEHOLD_STORAGE_CAP_BYTES,
      enabledApps: [App.PHOTOS, App.CINEMA, App.ARCADE],
      memberLimit: SEED_HOUSEHOLD_MEMBER_LIMIT,
    },
    note: 'Seed scenario household-member',
  })
  const token = new URL(inviteUrl).pathname.split('/').pop() ?? ''
  const owner = await signInByMagicLink(ctx, SEED_OWNER.email, SEED_OWNER.name)
  if ((await owner.iam.getViewer({})).household) {
    await admin.iam.revokeHouseholdInvite({ inviteId: invite?.id ?? '' })
    throw new Error(
      `${SEED_OWNER.email} already belongs to another household; remove them from it first`,
    )
  }
  const { household } = await owner.iam.joinHousehold({
    invite: { invite: { case: 'householdInviteToken', value: token } },
    householdName: SEED_HOUSEHOLD_NAME,
  })
  if (!household) {
    throw new Error(`joining ${SEED_HOUSEHOLD_NAME} returned no household`)
  }
  ctx.log(`Created ${SEED_HOUSEHOLD_NAME} owned by ${SEED_OWNER.email}`)
  return { owner, householdId: household.id }
}

/** Adds the member to the owner's household unless they are already in it. */
async function ensureMember(
  ctx: SeedContext,
  owner: SeedSession,
  householdId: string,
): Promise<void> {
  const { members, pendingInvites } = await owner.iam.listMembers({})
  if (members.some((m) => m.user?.email === SEED_MEMBER.email)) {
    ctx.log(`${SEED_MEMBER.email} is already a member`)
    return
  }

  // Sign-up joins the newest pending invite for the email, from any household, so send a
  // fresh one rather than reuse an older invite that another household's could outrank.
  const stale = pendingInvites.find((i) => i.email === SEED_MEMBER.email)
  if (stale) await owner.iam.cancelMemberInvite({ inviteId: stale.id })
  const { invite } = await owner.iam.inviteMember({
    email: SEED_MEMBER.email,
    role: Role.MEMBER,
  })
  if (!invite) {
    throw new Error(`inviting ${SEED_MEMBER.email} returned no invite`)
  }

  // A new account joins on sign-up. An account that already existed joins with the invite.
  const member = await signInByMagicLink(
    ctx,
    SEED_MEMBER.email,
    SEED_MEMBER.name,
  )
  const viewer = await member.iam.getViewer({})
  if (!viewer.household) {
    await member.iam.joinHousehold({
      invite: { invite: { case: 'memberInviteId', value: invite.id } },
    })
  } else if (viewer.household.id !== householdId) {
    await owner.iam.cancelMemberInvite({ inviteId: invite.id })
    throw new Error(`${SEED_MEMBER.email} already belongs to another household`)
  }
  ctx.log(`Added ${SEED_MEMBER.email} to ${SEED_HOUSEHOLD_NAME} as a Member`)
}

/** A household with its Owner and one Member, apart from the Super-Admin's own household. */
export async function householdMember(ctx: SeedContext): Promise<void> {
  const { owner, householdId } = await ensureHousehold(ctx)
  await ensureMember(ctx, owner, householdId)
}
