import { defineFlow } from '@lumavault/lumaflow'

import type { LumaVaultHandles } from '../stack'
import {
  OWNER_EMAIL,
  OWNER_HOUSEHOLD,
  OWNER_NAME,
  OWNER_NODE_ID,
  OWNER_PASSWORD,
  SIGN_IN_NODE_ID,
  WRONG_PASSWORD,
} from './constants'

export const signInFlow = defineFlow<LumaVaultHandles>({
  id: SIGN_IN_NODE_ID,
  parent: OWNER_NODE_ID,
  title: 'Password sign-in',
  steps: [
    {
      name: 'sign out from signed-in home to /login',
      async run(ctx) {
        await ctx.page
          .getByRole('heading', { name: OWNER_HOUSEHOLD })
          .waitFor({ state: 'visible' })

        // Sign out lives in the sidebar footer user menu rather than /account.
        await ctx.page.getByRole('button', { name: OWNER_EMAIL }).click()
        await ctx.page.getByRole('menuitem', { name: 'Sign out' }).click()

        await ctx.page.waitForURL((url) => url.pathname === '/login')
        await ctx.page
          .getByText('Sign in to LumaVault')
          .waitFor({ state: 'visible' })
      },
    },
    {
      name: 'submit wrong password and capture error feedback',
      async run(ctx) {
        await ctx.page.getByLabel('Email').fill(OWNER_EMAIL)
        // Scope to textbox because the Password tabpanel shares the Password label.
        await ctx.page
          .getByRole('textbox', { name: 'Password', exact: true })
          .fill(WRONG_PASSWORD)

        const signInButton = ctx.page.getByRole('button', {
          name: 'Sign in',
          exact: true,
        })
        await signInButton.click()

        await ctx.page
          .getByRole('alert')
          .filter({ hasText: 'Invalid email or password.' })
          .waitFor({ state: 'visible' })
        // Wait for the loading spinner to clear before capturing the error state.
        await signInButton
          .and(ctx.page.locator(':enabled'))
          .waitFor({ state: 'visible' })
        await ctx.capture('wrong-password-error')
      },
    },
    {
      name: 'sign back in with owner password and confirm home',
      async run(ctx) {
        await ctx.page
          .getByRole('textbox', { name: 'Password', exact: true })
          .fill(OWNER_PASSWORD)
        await ctx.page
          .getByRole('button', { name: 'Sign in', exact: true })
          .click()

        await ctx.page.waitForURL((url) => url.pathname === '/')
        await ctx.page
          .getByRole('heading', { name: OWNER_HOUSEHOLD })
          .waitFor({ state: 'visible' })
        await ctx.page
          .getByText(`Signed in as ${OWNER_NAME} (Owner)`)
          .waitFor({ state: 'visible' })
      },
    },
  ],
})
