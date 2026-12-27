import { SEED_HOUSEHOLD_NAME, SEED_MEMBER, SEED_OWNER } from '#/seed/constants'
import type { SeedContext } from '#/seed/context'
import { scenarios } from '#/seed/index'
import { signInByMagicLink, signInSuperAdmin } from '#/seed/session'
import { startSeedStack, type SeedStack } from '#test/support/seed-stack'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

describe('household-member seed scenario', () => {
  let stack: SeedStack
  let ctx: SeedContext

  beforeAll(async () => {
    stack = await startSeedStack('member')
    ctx = stack.ctx
  }, 180_000)

  afterAll(async () => {
    await stack?.close()
  }, 60_000)

  it('adds a household with a member, and a second run changes nothing', async () => {
    await scenarios['household-member'](ctx)
    await scenarios['household-member'](ctx)

    const admin = await signInSuperAdmin(ctx)
    const { households } = await admin.iam.listHouseholds({})
    const seeded = households.filter((h) => h.owner?.email === SEED_OWNER.email)
    expect(seeded).toHaveLength(1)
    expect(seeded[0]?.household?.name).toBe(SEED_HOUSEHOLD_NAME)
    expect(seeded[0]?.memberCount).toBe(2)
    expect(seeded[0]?.pendingInviteCount).toBe(0)

    const owner = await signInByMagicLink(
      ctx,
      SEED_OWNER.email,
      SEED_OWNER.name,
    )
    const { members } = await owner.iam.listMembers({})
    expect(members.map((m) => m.user?.email).sort()).toEqual(
      [SEED_MEMBER.email, SEED_OWNER.email].sort(),
    )
  }, 240_000)
})
