import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createForkManager,
  type ForkManager,
  type RunningBranch,
} from '@lumavault/lumaflow'
import { DEFAULT_ADMIN_DATABASE_URL } from '#/constants'
import { SEED_HOUSEHOLD_NAME, SEED_MEMBER, SEED_OWNER } from '#/seed/constants'
import type { SeedContext, SeedMail } from '#/seed/context'
import { scenarios } from '#/seed/index'
import { signInByMagicLink, signInSuperAdmin } from '#/seed/session'
import type { MailInbox } from '#/smtp'
import { createLumaVaultStack, type LumaVaultHandles } from '#/stack'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ADMIN_DB_URL = process.env.TEST_DATABASE_URL ?? DEFAULT_ADMIN_DATABASE_URL

// The stack's own inbox keeps raw messages, whose bodies are quoted-printable.
function decodeQuotedPrintable(raw: string): string {
  return raw
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-F]{2})/g, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
}

function inboxMail(inbox: MailInbox): SeedMail {
  return {
    async expectLink(recipient, pattern, send) {
      const seen = new Set(inbox.messages())
      await send()
      const message = await inbox.waitForMessage(
        (m) =>
          !seen.has(m) &&
          m.to.includes(recipient) &&
          pattern.test(decodeQuotedPrintable(m.raw)),
      )
      return pattern.exec(decodeQuotedPrintable(message.raw))?.[0] ?? ''
    },
  }
}

describe('household-member seed scenario', () => {
  let stateDir: string
  let manager: ForkManager<LumaVaultHandles>
  let branch: RunningBranch<LumaVaultHandles>
  let ctx: SeedContext

  beforeAll(async () => {
    stateDir = await mkdtemp(join(tmpdir(), 'lumavault-seed-'))
    manager = await createForkManager({
      stateDir,
      stack: createLumaVaultStack({ adminDatabaseUrl: ADMIN_DB_URL }),
      dbPrefix: `lf_seed${process.pid % 1000}_`,
      installSignalHandlers: false,
    })
    await manager.initRootCheckpoint('root')
    branch = await manager.fork('root')
    ctx = {
      apiUrl: branch.handles.apiUrl,
      portalUrl: branch.handles.portalUrl,
      databaseUrl: branch.handles.databaseUrl,
      mail: inboxMail(branch.handles.mail),
      log: () => {},
    }
  }, 180_000)

  afterAll(async () => {
    if (manager) {
      if (branch) await manager.teardownBranch(branch).catch(() => {})
      await manager.pruneSupersededCheckpoints(new Set()).catch(() => {})
      await manager.close()
    }
    if (stateDir) await rm(stateDir, { recursive: true, force: true })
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
