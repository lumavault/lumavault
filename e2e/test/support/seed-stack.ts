import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createForkManager } from '@lumavault/lumaflow'
import { DEFAULT_ADMIN_DATABASE_URL, FLOW_SERVICE_KEY } from '#/constants'
import type { SeedContext, SeedMail } from '#/seed/context'
import type { MailInbox } from '#/smtp'
import { createLumaVaultStack } from '#/stack'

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

export interface SeedStack {
  readonly ctx: SeedContext
  close(): Promise<void>
}

/** An isolated empty stack to seed. Name keeps databases of test files run side by side apart. */
export async function startSeedStack(name: string): Promise<SeedStack> {
  const stateDir = await mkdtemp(join(tmpdir(), 'lumavault-seed-'))
  const removeStateDir = () => rm(stateDir, { recursive: true, force: true })
  try {
    const manager = await createForkManager({
      stateDir,
      stack: createLumaVaultStack({ adminDatabaseUrl: ADMIN_DB_URL }),
      dbPrefix: `lf_${name}${process.pid % 1000}_`,
      installSignalHandlers: false,
    })
    try {
      await manager.initRootCheckpoint('root')
      const branch = await manager.fork('root')
      return {
        ctx: {
          apiUrl: branch.handles.apiUrl,
          portalUrl: branch.handles.portalUrl,
          databaseUrl: branch.handles.databaseUrl,
          gatewayUrl: branch.handles.gatewayUrl,
          serviceKey: FLOW_SERVICE_KEY,
          mail: inboxMail(branch.handles.mail),
          log: () => {},
        },
        async close() {
          await manager.teardownBranch(branch).catch(() => {})
          await manager.pruneSupersededCheckpoints(new Set()).catch(() => {})
          await manager.close()
          await removeStateDir()
        },
      }
    } catch (err) {
      await manager.pruneSupersededCheckpoints(new Set()).catch(() => {})
      await manager.close()
      throw err
    }
  } catch (err) {
    await removeStateDir()
    throw err
  }
}
