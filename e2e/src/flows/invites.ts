import {
  defineFlow,
  type RunningBranch,
  type StepContext,
} from '@lumavault/lumaflow'

import {
  backdateInviteExpiry,
  detachMemberAndReopenInvite,
  setHouseholdMemberLimitByOwnerEmail,
} from '../helpers/seed'
import type { LumaVaultHandles } from '../stack'
import {
  ADMIN_MEMBER_EMAIL,
  ADMIN_MEMBER_NAME,
  ADMIN_MEMBER_PASSWORD,
  CANCELED_INVITE_EMAIL,
  EXPIRED_INVITE_EMAIL,
  INVITE_ADMIN_NODE_ID,
  INVITE_CANCELED_NODE_ID,
  INVITE_EXPIRED_NODE_ID,
  INVITE_MEMBER_LIMIT_NODE_ID,
  INVITE_MEMBER_NODE_ID,
  LIMIT_BLOCKED_EMAIL,
  LIMIT_INVITE_EMAIL,
  LIMIT_INVITE_NAME,
  LIMIT_INVITE_PASSWORD,
  MEMBER_EMAIL,
  MEMBER_NAME,
  MEMBER_PASSWORD,
  OWNER_EMAIL,
  OWNER_HOUSEHOLD,
  OWNER_NAME,
  OWNER_NODE_ID,
  OWNER_PASSWORD,
} from './constants'

const inviteUrlsByBranch = new WeakMap<RunningBranch<LumaVaultHandles>, string>()

function storeBranchInviteUrl(
  branch: RunningBranch<LumaVaultHandles>,
  inviteUrl: string,
): string {
  const inviteId = extractInviteId(inviteUrl)
  inviteUrlsByBranch.set(branch, inviteUrl)
  return inviteId
}

function getBranchInviteUrl(branch: RunningBranch<LumaVaultHandles>): string {
  const inviteUrl = inviteUrlsByBranch.get(branch)
  if (!inviteUrl) {
    throw new Error(`missing stored inviteUrl for branch ${branch.id}`)
  }
  return inviteUrl
}

function extractInviteId(inviteUrl: string): string {
  const parsed = new URL(inviteUrl)
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length !== 3 || segments[0] !== 'invite' || segments[1] !== 'member') {
    throw new Error(`unexpected member invite URL: ${inviteUrl}`)
  }
  const inviteId = segments[2]
  if (!inviteId) {
    throw new Error(`missing invite id in URL: ${inviteUrl}`)
  }
  return inviteId
}

type FlowPage = StepContext<LumaVaultHandles>['page']

async function navigateFromHomeToHousehold(page: FlowPage): Promise<void> {
  await page
    .getByRole('heading', { name: OWNER_HOUSEHOLD })
    .waitFor({ state: 'visible' })
  await page.getByRole('button', { name: 'Manage household' }).click()
  await page.waitForURL((url) => url.pathname === '/household')
  await page
    .getByRole('heading', { name: OWNER_HOUSEHOLD })
    .waitFor({ state: 'visible' })
  await page.getByText('Invite members').waitFor({ state: 'visible' })
}

async function createMemberInvite(
  page: FlowPage,
  email: string,
  roleLabel?: 'Admin',
): Promise<string> {
  await page.getByLabel('Email').fill(email)
  if (roleLabel) {
    await page.getByLabel('Role').click()
    await page.getByRole('option', { name: roleLabel }).click()
    await page
      .getByLabel('Role')
      .filter({ hasText: roleLabel })
      .waitFor({ state: 'visible' })
  }
  await page.getByRole('button', { name: 'Send invite' }).click()

  const linkInput = page.getByLabel('Member invite link')
  await linkInput.waitFor({ state: 'visible' })
  await page
    .getByRole('heading', { name: 'Pending invitations' })
    .waitFor({ state: 'visible' })
  await page.locator('tr', { hasText: email }).waitFor({ state: 'visible' })

  return linkInput.inputValue()
}

export const inviteMemberFlow = defineFlow<LumaVaultHandles>({
  id: INVITE_MEMBER_NODE_ID,
  parent: OWNER_NODE_ID,
  title: 'Household member invite accept',
  steps: [
    {
      name: 'create member invite on /household',
      async run(ctx) {
        await navigateFromHomeToHousehold(ctx.page)
        const inviteUrl = await createMemberInvite(ctx.page, MEMBER_EMAIL)
        storeBranchInviteUrl(ctx.branch, inviteUrl)
        await ctx.page.getByText('2 seats remaining').waitFor({ state: 'visible' })
        await ctx.capture('pending-member-invite')
      },
    },
    {
      name: 'open member invite link unauthenticated',
      async run(ctx) {
        const inviteUrl = getBranchInviteUrl(ctx.branch)
        await ctx.context.clearCookies()
        await ctx.page.goto(inviteUrl)

        await ctx.page
          .getByText(`Join ${OWNER_HOUSEHOLD}`)
          .waitFor({ state: 'visible' })
        await ctx.page
          .getByText(`${OWNER_NAME} invited ${MEMBER_EMAIL}`)
          .waitFor({ state: 'visible' })
        await ctx.page.getByLabel('Your name').waitFor({ state: 'visible' })
        await ctx.capture('member-invite-preview')
      },
    },
    {
      name: 'create member account and verify joined member view',
      async run(ctx) {
        await ctx.page.getByLabel('Your name').fill(MEMBER_NAME)
        // Exclude the Show password toggle button via exact label matching.
        await ctx.page
          .getByLabel('Password', { exact: true })
          .fill(MEMBER_PASSWORD)
        await ctx.page
          .getByRole('button', { name: 'Create account and continue' })
          .click()

        await ctx.page.waitForURL((url) => url.pathname === '/')
        await ctx.page
          .getByRole('heading', { name: OWNER_HOUSEHOLD })
          .waitFor({ state: 'visible' })
        await ctx.page
          .getByText(`Signed in as ${MEMBER_NAME} (Member)`)
          .waitFor({ state: 'visible' })

        await ctx.page.getByRole('button', { name: 'Manage household' }).click()
        await ctx.page.waitForURL((url) => url.pathname === '/household')
        await ctx.page
          .getByRole('heading', { name: OWNER_HOUSEHOLD })
          .waitFor({ state: 'visible' })
        await ctx.page
          .getByText(`${MEMBER_NAME} (you)`)
          .waitFor({ state: 'visible' })
        await ctx.page
          .locator('tr', { hasText: MEMBER_NAME })
          .getByText('Member', { exact: true })
          .waitFor({ state: 'visible' })
        await ctx.page.getByText('2 of 4 seats in use').waitFor({ state: 'visible' })
        await ctx.page.getByText('Invite members').waitFor({ state: 'hidden' })
      },
    },
  ],
})

export const inviteAdminFlow = defineFlow<LumaVaultHandles>({
  id: INVITE_ADMIN_NODE_ID,
  parent: OWNER_NODE_ID,
  title: 'Household Admin-role invite accept',
  steps: [
    {
      name: 'create Admin-role invite on /household',
      async run(ctx) {
        await navigateFromHomeToHousehold(ctx.page)
        const inviteUrl = await createMemberInvite(
          ctx.page,
          ADMIN_MEMBER_EMAIL,
          'Admin',
        )
        storeBranchInviteUrl(ctx.branch, inviteUrl)
        await ctx.page
          .locator('tr', { hasText: ADMIN_MEMBER_EMAIL })
          .getByText('Admin', { exact: true })
          .waitFor({ state: 'visible' })
        await ctx.capture('pending-admin-invite')
      },
    },
    {
      name: 'open Admin invite link unauthenticated',
      async run(ctx) {
        const inviteUrl = getBranchInviteUrl(ctx.branch)
        await ctx.context.clearCookies()
        await ctx.page.goto(inviteUrl)

        await ctx.page
          .getByText(`Join ${OWNER_HOUSEHOLD}`)
          .waitFor({ state: 'visible' })
        await ctx.page
          .getByText(`${OWNER_NAME} invited ${ADMIN_MEMBER_EMAIL}`)
          .waitFor({ state: 'visible' })
        await ctx.page.getByText('Admin', { exact: true }).waitFor({ state: 'visible' })
        await ctx.capture('admin-invite-preview')
      },
    },
    {
      name: 'create Admin account and verify joined Admin view',
      async run(ctx) {
        await ctx.page.getByLabel('Your name').fill(ADMIN_MEMBER_NAME)
        await ctx.page
          .getByLabel('Password', { exact: true })
          .fill(ADMIN_MEMBER_PASSWORD)
        await ctx.page
          .getByRole('button', { name: 'Create account and continue' })
          .click()

        await ctx.page.waitForURL((url) => url.pathname === '/')
        await ctx.page
          .getByRole('heading', { name: OWNER_HOUSEHOLD })
          .waitFor({ state: 'visible' })
        await ctx.page
          .getByText(`Signed in as ${ADMIN_MEMBER_NAME} (Admin)`)
          .waitFor({ state: 'visible' })

        await ctx.page.getByRole('button', { name: 'Manage household' }).click()
        await ctx.page.waitForURL((url) => url.pathname === '/household')
        await ctx.page
          .getByRole('heading', { name: OWNER_HOUSEHOLD })
          .waitFor({ state: 'visible' })
        await ctx.page
          .getByText(`${ADMIN_MEMBER_NAME} (you)`)
          .waitFor({ state: 'visible' })
        // HouseholdMembersCard renders an editable Role select for an Admin's own row.
        await ctx.page
          .getByLabel(`Role for ${ADMIN_MEMBER_NAME}`)
          .filter({ hasText: 'Admin' })
          .waitFor({ state: 'visible' })
        await ctx.page.getByText('2 of 4 seats in use').waitFor({ state: 'visible' })
        await ctx.page.getByText('Invite members').waitFor({ state: 'visible' })
        await ctx.page.getByText('2 seats remaining').waitFor({ state: 'visible' })
      },
    },
  ],
})

export const inviteCanceledFlow = defineFlow<LumaVaultHandles>({
  id: INVITE_CANCELED_NODE_ID,
  parent: OWNER_NODE_ID,
  title: 'Canceled household invite',
  steps: [
    {
      name: 'create and cancel member invite on /household',
      async run(ctx) {
        await navigateFromHomeToHousehold(ctx.page)
        const inviteUrl = await createMemberInvite(ctx.page, CANCELED_INVITE_EMAIL)
        storeBranchInviteUrl(ctx.branch, inviteUrl)

        await ctx.page
          .getByRole('button', {
            name: `Cancel invite for ${CANCELED_INVITE_EMAIL}`,
          })
          .click()

        await ctx.page
          .getByRole('heading', { name: 'Pending invitations' })
          .waitFor({ state: 'hidden' })
        await ctx.page.getByText('3 seats remaining').waitFor({ state: 'visible' })
        await ctx.capture('invite-canceled-on-household')
      },
    },
    {
      name: 'open canceled invite link and verify revoked error screen',
      async run(ctx) {
        const inviteUrl = getBranchInviteUrl(ctx.branch)
        await ctx.context.clearCookies()
        await ctx.page.goto(inviteUrl)

        await ctx.page.getByText('Invite unavailable').waitFor({ state: 'visible' })
        await ctx.page
          .getByRole('alert')
          .filter({ hasText: 'invite was revoked' })
          .waitFor({ state: 'visible' })
      },
    },
  ],
})

export const inviteExpiredFlow = defineFlow<LumaVaultHandles>({
  id: INVITE_EXPIRED_NODE_ID,
  parent: OWNER_NODE_ID,
  title: 'Expired household invite',
  steps: [
    {
      name: 'create member invite and backdate expiry in branch database',
      async run(ctx) {
        await navigateFromHomeToHousehold(ctx.page)
        const inviteUrl = await createMemberInvite(ctx.page, EXPIRED_INVITE_EMAIL)
        const inviteId = storeBranchInviteUrl(ctx.branch, inviteUrl)
        await backdateInviteExpiry(ctx.branch.handles.databaseUrl, inviteId)
      },
    },
    {
      name: 'open expired invite link and verify expired error screen',
      async run(ctx) {
        const inviteUrl = getBranchInviteUrl(ctx.branch)
        await ctx.context.clearCookies()
        await ctx.page.goto(inviteUrl)

        await ctx.page.getByText('Invite unavailable').waitFor({ state: 'visible' })
        await ctx.page
          .getByRole('alert')
          .filter({ hasText: 'invite has expired' })
          .waitFor({ state: 'visible' })
      },
    },
  ],
})

export const inviteMemberLimitFlow = defineFlow<LumaVaultHandles>({
  id: INVITE_MEMBER_LIMIT_NODE_ID,
  parent: OWNER_NODE_ID,
  title: 'Household member limit enforcement',
  steps: [
    {
      name: 'create pending invite and set household member limit to 1',
      async run(ctx) {
        await navigateFromHomeToHousehold(ctx.page)
        const inviteUrl = await createMemberInvite(ctx.page, LIMIT_INVITE_EMAIL)
        storeBranchInviteUrl(ctx.branch, inviteUrl)

        await setHouseholdMemberLimitByOwnerEmail(
          ctx.branch.handles.databaseUrl,
          OWNER_EMAIL,
          1,
        )
      },
    },
    {
      name: 'verify InviteMember RPC error and no-seats-remaining UI on /household',
      async run(ctx) {
        await ctx.page.getByLabel('Email').fill(LIMIT_BLOCKED_EMAIL)
        const sendInviteButton = ctx.page.getByRole('button', {
          name: 'Send invite',
        })
        await sendInviteButton.click()

        await ctx.page
          .getByRole('alert')
          .filter({ hasText: 'the household has no free seats' })
          .waitFor({ state: 'visible' })
        await sendInviteButton
          .and(ctx.page.locator(':enabled'))
          .waitFor({ state: 'visible' })
        await ctx.capture('invite-member-limit-rpc-error')

        await ctx.page.reload()
        await ctx.page.getByText('0 seats remaining').waitFor({ state: 'visible' })
        await ctx.page
          .getByRole('alert')
          .filter({ hasText: 'No seats remaining' })
          .waitFor({ state: 'visible' })
        await sendInviteButton
          .and(ctx.page.locator(':disabled'))
          .waitFor({ state: 'visible' })
        await ctx.capture('household-no-seats-remaining')
      },
    },
    {
      name: 'sign up invitee, detach membership, and verify JoinHousehold limit error',
      async run(ctx) {
        const inviteUrl = getBranchInviteUrl(ctx.branch)
        const inviteId = extractInviteId(inviteUrl)

        await ctx.context.clearCookies()
        await ctx.page.goto(inviteUrl)

        await ctx.page
          .getByText(`Join ${OWNER_HOUSEHOLD}`)
          .waitFor({ state: 'visible' })
        await ctx.page.getByLabel('Your name').fill(LIMIT_INVITE_NAME)
        await ctx.page
          .getByLabel('Password', { exact: true })
          .fill(LIMIT_INVITE_PASSWORD)
        await ctx.page
          .getByRole('button', { name: 'Create account and continue' })
          .click()

        await ctx.page.waitForURL((url) => url.pathname === '/')
        await ctx.page
          .getByRole('heading', { name: OWNER_HOUSEHOLD })
          .waitFor({ state: 'visible' })

        // Better Auth sign-up auto-joins without checking member_limit, so detach to exercise JoinHousehold.
        await detachMemberAndReopenInvite(
          ctx.branch.handles.databaseUrl,
          LIMIT_INVITE_EMAIL,
          inviteId,
        )

        await ctx.page.goto(inviteUrl)
        const joinButton = ctx.page.getByRole('button', {
          name: `Join ${OWNER_HOUSEHOLD}`,
        })
        await joinButton.waitFor({ state: 'visible' })
        await joinButton.click()

        await ctx.page
          .getByRole('alert')
          .filter({ hasText: 'the household has no free seats' })
          .waitFor({ state: 'visible' })
        await joinButton
          .and(ctx.page.locator(':enabled'))
          .waitFor({ state: 'visible' })
        await ctx.capture('join-household-member-limit-rpc-error')
      },
    },
    {
      name: 'sign back in as owner on persistent /household member-limit view',
      async run(ctx) {
        await ctx.context.clearCookies()
        await ctx.page.goto(`${ctx.branch.handles.portalUrl}/login`)
        await ctx.page
          .getByText('Sign in to LumaVault')
          .waitFor({ state: 'visible' })

        await ctx.page.getByLabel('Email').fill(OWNER_EMAIL)
        await ctx.page
          .getByRole('textbox', { name: 'Password', exact: true })
          .fill(OWNER_PASSWORD)
        await ctx.page.getByRole('button', { name: 'Sign in', exact: true }).click()

        await ctx.page.waitForURL((url) => url.pathname === '/')
        await navigateFromHomeToHousehold(ctx.page)
        await ctx.page.getByText('0 seats remaining').waitFor({ state: 'visible' })
        await ctx.page
          .getByRole('alert')
          .filter({ hasText: 'No seats remaining' })
          .waitFor({ state: 'visible' })
        await ctx.page.getByText('1 of 1 seats in use').waitFor({ state: 'visible' })
      },
    },
  ],
})

export const inviteFlows = [
  inviteMemberFlow,
  inviteAdminFlow,
  inviteCanceledFlow,
  inviteExpiredFlow,
  inviteMemberLimitFlow,
] as const
