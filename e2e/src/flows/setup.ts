import { defineFlow } from '@lumavault/lumaflow'

import type { LumaVaultHandles } from '../stack'
import {
  MISMATCH_PASSWORD,
  OWNER_EMAIL,
  OWNER_HOUSEHOLD,
  OWNER_NAME,
  OWNER_NODE_ID,
  OWNER_PASSWORD,
  WEAK_PASSWORD,
} from './constants'

export const setupFlow = defineFlow<LumaVaultHandles>({
  id: OWNER_NODE_ID,
  title: 'First-run setup',
  steps: [
    {
      name: 'open fresh portal and redirect to /setup',
      async run(ctx) {
        await ctx.page.goto(ctx.branch.handles.portalUrl)
        await ctx.page.waitForURL((url) => url.pathname === '/setup')
        // AuthCard renders its title inside a CardTitle div rather than a heading role.
        await ctx.page.getByText('Set up LumaVault').waitFor({ state: 'visible' })
      },
    },
    {
      name: 'capture validation feedback for weak password and mismatched confirmation',
      async run(ctx) {
        await ctx.page.getByLabel('Your name').fill(OWNER_NAME)
        await ctx.page.getByLabel('Email').fill(OWNER_EMAIL)
        await ctx.page.getByLabel('Household name').fill(OWNER_HOUSEHOLD)

        // Match PasswordInput exactly so the Show password toggle button is excluded.
        await ctx.page
          .getByLabel('Password', { exact: true })
          .fill(WEAK_PASSWORD)
        await ctx.page
          .getByLabel('Confirm password', { exact: true })
          .fill(WEAK_PASSWORD)
        await ctx.page.getByRole('button', { name: 'Complete setup' }).click()

        await ctx.page
          .getByRole('alert')
          .filter({ hasText: 'Password must be at least 8 characters.' })
          .waitFor({ state: 'visible' })
        await ctx.capture('weak-password-validation')

        await ctx.page
          .getByLabel('Password', { exact: true })
          .fill(OWNER_PASSWORD)
        await ctx.page
          .getByLabel('Confirm password', { exact: true })
          .fill(MISMATCH_PASSWORD)
        await ctx.page.getByRole('button', { name: 'Complete setup' }).click()

        await ctx.page
          .getByRole('alert')
          .filter({ hasText: 'Passwords do not match.' })
          .waitFor({ state: 'visible' })
        await ctx.capture('password-mismatch-validation')
      },
    },
    {
      name: 'complete first-run setup and land on signed-in home',
      async run(ctx) {
        await ctx.page
          .getByLabel('Password', { exact: true })
          .fill(OWNER_PASSWORD)
        await ctx.page
          .getByLabel('Confirm password', { exact: true })
          .fill(OWNER_PASSWORD)
        await ctx.page.getByRole('button', { name: 'Complete setup' }).click()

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
