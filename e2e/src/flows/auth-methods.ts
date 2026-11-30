import {
  defineFlow,
  type RunningBranch,
  type StepContext,
} from '@lumavault/lumaflow'

import { waitForMagicLink } from '../helpers/smtp'
import type { LumaVaultHandles } from '../stack'
import {
  MAGIC_LINK_NODE_ID,
  OWNER_EMAIL,
  OWNER_HOUSEHOLD,
  OWNER_NAME,
  OWNER_NODE_ID,
  PASSKEY_NAME,
  PASSKEY_NODE_ID,
} from './constants'

const magicLinkRequestedAtByBranch = new WeakMap<
  RunningBranch<LumaVaultHandles>,
  Date
>()

type FlowPage = StepContext<LumaVaultHandles>['page']

async function signOutViaUserMenu(page: FlowPage): Promise<void> {
  await page.getByRole('button', { name: OWNER_EMAIL }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await page.waitForURL((url) => url.pathname === '/login')
  await page.getByText('Sign in to LumaVault').waitFor({ state: 'visible' })
}

async function confirmSignedInOwnerHome(page: FlowPage): Promise<void> {
  await page.waitForURL((url) => url.pathname === '/')
  await page
    .getByRole('heading', { name: OWNER_HOUSEHOLD })
    .waitFor({ state: 'visible' })
  await page
    .getByText(`Signed in as ${OWNER_NAME} (Owner)`)
    .waitFor({ state: 'visible' })
}

export const magicLinkFlow = defineFlow<LumaVaultHandles>({
  id: MAGIC_LINK_NODE_ID,
  parent: OWNER_NODE_ID,
  title: 'Magic-link sign-in',
  steps: [
    {
      name: 'sign out from signed-in home to /login',
      async run(ctx) {
        await ctx.page
          .getByRole('heading', { name: OWNER_HOUSEHOLD })
          .waitFor({ state: 'visible' })
        await ctx.page
          .getByText(`Signed in as ${OWNER_NAME} (Owner)`)
          .waitFor({ state: 'visible' })

        await signOutViaUserMenu(ctx.page)
      },
    },
    {
      name: 'request magic link for owner and capture confirmation',
      async run(ctx) {
        await ctx.page.getByRole('tab', { name: 'Magic link' }).click()
        const panel = ctx.page.getByRole('tabpanel', { name: 'Magic link' })
        await panel.getByLabel('Email').fill(OWNER_EMAIL)

        // Clear prior messages on this branch and record request time before submitting.
        ctx.branch.handles.mail.clear()
        magicLinkRequestedAtByBranch.set(ctx.branch, new Date())

        await panel.getByRole('button', { name: 'Send sign-in link' }).click()

        await panel
          .getByRole('alert')
          .filter({ hasText: 'Check your email' })
          .waitFor({ state: 'visible' })
        await panel
          .getByText(
            `We sent a one-time sign-in link to ${OWNER_EMAIL}. Open it on this device to sign in.`,
          )
          .waitFor({ state: 'visible' })
        await ctx.capture('magic-link-sent')
      },
    },
    {
      name: 'open magic link from branch SMTP inbox and confirm signed-in home',
      async run(ctx) {
        const since = magicLinkRequestedAtByBranch.get(ctx.branch)
        const { url } = await waitForMagicLink(ctx.branch.handles.mail, {
          to: OWNER_EMAIL,
          apiUrl: ctx.branch.handles.apiUrl,
          ...(since !== undefined ? { since } : {}),
        })

        await ctx.page.goto(url)
        await confirmSignedInOwnerHome(ctx.page)
      },
    },
  ],
})

export const passkeyFlow = defineFlow<LumaVaultHandles>({
  id: PASSKEY_NODE_ID,
  parent: OWNER_NODE_ID,
  title: 'Passkey registration and sign-in',
  steps: [
    {
      name: 'navigate to /account and register passkey with virtual authenticator',
      async run(ctx) {
        await ctx.page
          .getByRole('heading', { name: OWNER_HOUSEHOLD })
          .waitFor({ state: 'visible' })
        await ctx.ensureVirtualAuthenticator()

        await ctx.page.getByRole('button', { name: OWNER_EMAIL }).click()
        await ctx.page.getByRole('menuitem', { name: 'Account' }).click()
        await ctx.page.waitForURL((url) => url.pathname === '/account')
        await ctx.page
          .getByRole('heading', { name: 'Account' })
          .waitFor({ state: 'visible' })
        await ctx.page
          .getByText('No passkeys registered')
          .waitFor({ state: 'visible' })

        const passkeyNameInput = ctx.page.getByLabel('Passkey name')
        await passkeyNameInput.fill(PASSKEY_NAME)

        const addPasskeyButton = ctx.page.getByRole('button', {
          name: 'Add passkey',
        })
        await addPasskeyButton.click()

        await ctx.page
          .getByText(PASSKEY_NAME, { exact: true })
          .waitFor({ state: 'visible' })
        await ctx.page
          .getByRole('button', { name: `Delete ${PASSKEY_NAME}` })
          .waitFor({ state: 'visible' })
        await ctx.page
          .getByText('No passkeys registered')
          .waitFor({ state: 'hidden' })
        await addPasskeyButton
          .and(ctx.page.locator(':enabled'))
          .waitFor({ state: 'visible' })

        await ctx.capture('passkey-registered')
      },
    },
    {
      name: 'sign out from /account to /login',
      async run(ctx) {
        await signOutViaUserMenu(ctx.page)
      },
    },
    {
      name: 'sign back in with passkey and confirm signed-in home',
      async run(ctx) {
        await ctx.ensureVirtualAuthenticator()
        await ctx.page
          .getByRole('button', { name: 'Sign in with a passkey' })
          .click()
        await confirmSignedInOwnerHome(ctx.page)
      },
    },
  ],
})

export const authMethodFlows = [magicLinkFlow, passkeyFlow] as const
