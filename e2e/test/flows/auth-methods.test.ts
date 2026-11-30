import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildFlowGraph,
  createForkManager,
  createLiveBrowserAdapter,
  listManagedDatabases,
  loadFlowTree,
  openLiveSession,
  replayNodeFromParent,
  runFlowTree,
  type LiveBrowserHandle,
  type ReplayBrowserAdapter,
} from '@lumavault/lumaflow'
import { DEFAULT_ADMIN_DATABASE_URL } from '#/constants'
import {
  INVITE_ADMIN_NODE_ID,
  INVITE_CANCELED_NODE_ID,
  INVITE_EXPIRED_NODE_ID,
  INVITE_MEMBER_LIMIT_NODE_ID,
  INVITE_MEMBER_NODE_ID,
  MAGIC_LINK_NODE_ID,
  OWNER_EMAIL,
  OWNER_HOUSEHOLD,
  OWNER_NAME,
  OWNER_NODE_ID,
  PASSKEY_NAME,
  PASSKEY_NODE_ID,
  SIGN_IN_NODE_ID,
} from '#/flows/constants'
import { flowTree } from '#/index'
import { createLumaVaultStack } from '#/stack'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ADMIN_DB_URL = process.env.TEST_DATABASE_URL ?? DEFAULT_ADMIN_DATABASE_URL
const E2E_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

interface PersistedBrowserJson {
  readonly authenticator?: {
    readonly credentials?: ReadonlyArray<{
      readonly credentialId: string
      readonly rpId: string
      readonly signCount: number
    }>
  }
}

async function assertRunArtifactExists(
  runDir: string,
  relativePath: string | undefined,
): Promise<void> {
  expect(relativePath).toBeTruthy()
  await access(join(runDir, relativePath!))
}

async function assertFileExists(path: string): Promise<void> {
  await access(path)
}

async function readDbPasskeyCounter(
  databaseUrl: string,
  passkeyName: string,
): Promise<number> {
  const client = new pg.Client({ connectionString: databaseUrl })
  await client.connect()
  try {
    const res = await client.query<{ counter: number }>(
      `select counter from auth.passkey where name = $1 limit 1`,
      [passkeyName],
    )
    const row = res.rows[0]
    if (!row) {
      throw new Error(`no auth.passkey row found for ${passkeyName}`)
    }
    return row.counter
  } finally {
    await client.end()
  }
}

describe('magic-link and passkey sign-in flows', () => {
  const testPrefix = `lf_a${process.pid % 1000}_`
  let stateDir: string

  beforeAll(async () => {
    stateDir = await mkdtemp(join(tmpdir(), 'lumavault-auth-methods-'))
  })

  afterAll(async () => {
    if (stateDir) {
      try {
        const manager = await createForkManager({
          stateDir,
          stack: createLumaVaultStack({
            adminDatabaseUrl: ADMIN_DB_URL,
            skipBuild: true,
          }),
          dbPrefix: testPrefix,
          sweepOnStart: false,
          installSignalHandlers: false,
        })
        try {
          await manager.pruneSupersededCheckpoints(new Set())
        } finally {
          await manager.close()
        }
      } catch {
        // Best-effort cleanup if the test aborted before creating checkpoints.
      }
      await rm(stateDir, { recursive: true, force: true })
    }
  }, 60_000)

  it('wires magic-link and passkey flows as parallel children of signed-in-owner', async () => {
    const loaded = await loadFlowTree('src/index.ts', E2E_DIR)
    const graph = buildFlowGraph(loaded.flows)

    expect(graph.roots.map((node) => node.id)).toEqual([OWNER_NODE_ID])
    expect(graph.nodeOrder).toEqual(
      expect.arrayContaining([
        OWNER_NODE_ID,
        SIGN_IN_NODE_ID,
        INVITE_MEMBER_NODE_ID,
        INVITE_ADMIN_NODE_ID,
        INVITE_CANCELED_NODE_ID,
        INVITE_EXPIRED_NODE_ID,
        INVITE_MEMBER_LIMIT_NODE_ID,
        MAGIC_LINK_NODE_ID,
        PASSKEY_NODE_ID,
      ]),
    )
    expect(
      graph.childrenById.get(OWNER_NODE_ID)?.map((node) => node.id),
    ).toEqual(
      expect.arrayContaining([
        SIGN_IN_NODE_ID,
        MAGIC_LINK_NODE_ID,
        PASSKEY_NODE_ID,
      ]),
    )
  }, 30_000)

  it('runs magic-link and passkey flows, persists authenticator state, and supports live session and step replay', async () => {
    const stack = createLumaVaultStack({ adminDatabaseUrl: ADMIN_DB_URL })
    const result = await runFlowTree(
      { stack, flows: flowTree.flows },
      {
        stateDir,
        filter: [MAGIC_LINK_NODE_ID, PASSKEY_NODE_ID],
        concurrency: 2,
        dbPrefix: testPrefix,
        installSignalHandlers: false,
      },
    )

    expect(result.manifest.status).toBe('passed')
    expect(result.manifest.nodeOrder).toEqual([
      OWNER_NODE_ID,
      MAGIC_LINK_NODE_ID,
      PASSKEY_NODE_ID,
    ])

    for (const nodeId of [
      OWNER_NODE_ID,
      MAGIC_LINK_NODE_ID,
      PASSKEY_NODE_ID,
    ]) {
      const nodeResult = result.manifest.nodes[nodeId]
      expect(nodeResult?.status).toBe('passed')
      expect(nodeResult?.checkpointId).toBeTruthy()

      await assertFileExists(
        join(stateDir, 'checkpoints', nodeResult!.checkpointId!, 'manifest.json'),
      )
      await assertFileExists(
        join(stateDir, 'checkpoints', nodeResult!.checkpointId!, 'browser.json'),
      )
      await assertRunArtifactExists(
        result.runDir,
        nodeResult!.artifacts.viewportScreenshot,
      )
      await assertRunArtifactExists(
        result.runDir,
        nodeResult!.artifacts.fullPageScreenshot,
      )
      await assertRunArtifactExists(
        result.runDir,
        nodeResult!.artifacts.a11ySnapshot,
      )
      await assertRunArtifactExists(result.runDir, nodeResult!.artifacts.trace)

      for (const capture of nodeResult!.captures) {
        await assertRunArtifactExists(result.runDir, capture.viewportScreenshot)
        await assertRunArtifactExists(result.runDir, capture.fullPageScreenshot)
        await assertRunArtifactExists(result.runDir, capture.a11ySnapshot)
      }
    }

    expect(
      result.manifest.nodes[MAGIC_LINK_NODE_ID]?.captures.map((c) => c.label),
    ).toEqual(['magic-link-sent'])
    expect(
      result.manifest.nodes[PASSKEY_NODE_ID]?.captures.map((c) => c.label),
    ).toEqual(['passkey-registered'])

    const passkeyCheckpointId =
      result.manifest.nodes[PASSKEY_NODE_ID]!.checkpointId!
    const browserJson = JSON.parse(
      await readFile(
        join(stateDir, 'checkpoints', passkeyCheckpointId, 'browser.json'),
        'utf8',
      ),
    ) as PersistedBrowserJson
    const persistedCreds = browserJson.authenticator?.credentials ?? []
    expect(persistedCreds).toHaveLength(1)
    expect(persistedCreds[0]?.rpId).toBe('localhost')
    expect(persistedCreds[0]?.signCount).toBeGreaterThanOrEqual(1)

    // Verify openLiveSession restores virtual authenticator and increments signCount on re-auth.
    let jumpHandle: LiveBrowserHandle | undefined
    const baseAdapter = createLiveBrowserAdapter({ headless: true })
    const jumpAdapter: ReplayBrowserAdapter = {
      async launchSession(options) {
        jumpHandle = await baseAdapter.launchSession(options)
        return jumpHandle
      },
    }

    const liveSession = await openLiveSession({
      stack: createLumaVaultStack({
        adminDatabaseUrl: ADMIN_DB_URL,
        skipBuild: true,
      }),
      stateDir,
      nodeId: PASSKEY_NODE_ID,
      headless: true,
      dbPrefix: testPrefix,
      sweepOnStart: false,
      browserAdapter: jumpAdapter,
    })

    try {
      const snapshot = await liveSession.waitUntilReady()
      expect(snapshot.status).toBe('ready')
      expect(jumpHandle).toBeDefined()
      expect(jumpHandle?.authenticator).toBeDefined()

      const restoredCreds = await jumpHandle!.authenticator!.getCredentials()
      expect(restoredCreds).toHaveLength(1)
      const initialSignCount = restoredCreds[0]!.signCount
      expect(
        await readDbPasskeyCounter(
          liveSession.branch.handles.databaseUrl,
          PASSKEY_NAME,
        ),
      ).toBe(initialSignCount)

      expect(new URL(jumpHandle!.page.url()).pathname).toBe('/')
      await jumpHandle!.page
        .getByRole('heading', { name: OWNER_HOUSEHOLD })
        .waitFor({ state: 'visible' })

      await jumpHandle!.page.getByRole('button', { name: OWNER_EMAIL }).click()
      await jumpHandle!.page
        .getByRole('menuitem', { name: 'Sign out' })
        .click()
      await jumpHandle!.page.waitForURL((url) => url.pathname === '/login')

      await jumpHandle!.page
        .getByRole('button', { name: 'Sign in with a passkey' })
        .click()
      await jumpHandle!.page.waitForURL((url) => url.pathname === '/')
      await jumpHandle!.page
        .getByRole('heading', { name: OWNER_HOUSEHOLD })
        .waitFor({ state: 'visible' })
      await jumpHandle!.page
        .getByText(`Signed in as ${OWNER_NAME} (Owner)`)
        .waitFor({ state: 'visible' })

      const updatedCreds = await jumpHandle!.authenticator!.getCredentials()
      expect(updatedCreds[0]!.signCount).toBeGreaterThan(initialSignCount)
      expect(
        await readDbPasskeyCounter(
          liveSession.branch.handles.databaseUrl,
          PASSKEY_NAME,
        ),
      ).toBe(updatedCreds[0]!.signCount)
    } finally {
      await liveSession.stop()
    }

    // Verify replayNodeFromParent runs both passkey and magic-link steps cleanly from signed-in-owner.
    const replayTree = {
      stack: createLumaVaultStack({
        adminDatabaseUrl: ADMIN_DB_URL,
        skipBuild: true,
      }),
      flows: flowTree.flows,
    }

    for (const replayNodeId of [PASSKEY_NODE_ID, MAGIC_LINK_NODE_ID]) {
      let replayHandle: LiveBrowserHandle | undefined
      const replayAdapter: ReplayBrowserAdapter = {
        async launchSession(options) {
          replayHandle = await baseAdapter.launchSession(options)
          return replayHandle
        },
      }

      const replaySession = await replayNodeFromParent({
        tree: replayTree,
        nodeId: replayNodeId,
        stateDir,
        headless: true,
        slowMoMs: 0,
        overlay: false,
        dbPrefix: testPrefix,
        sweepOnStart: false,
        browserAdapter: replayAdapter,
      })

      try {
        const replaySnapshot = await replaySession.waitUntilReady()
        expect(replaySnapshot.status).toBe('ready')
        expect(replaySnapshot.completedSteps).toHaveLength(3)
        expect(replayHandle).toBeDefined()
        expect(new URL(replayHandle!.page.url()).pathname).toBe('/')
        await replayHandle!.page
          .getByRole('heading', { name: OWNER_HOUSEHOLD })
          .waitFor({ state: 'visible' })
        await replayHandle!.page
          .getByText(`Signed in as ${OWNER_NAME} (Owner)`)
          .waitFor({ state: 'visible' })
      } finally {
        await replaySession.stop()
      }
    }

    const cleanupManager = await createForkManager({
      stateDir,
      stack: createLumaVaultStack({
        adminDatabaseUrl: ADMIN_DB_URL,
        skipBuild: true,
      }),
      dbPrefix: testPrefix,
      sweepOnStart: false,
      installSignalHandlers: false,
    })
    try {
      await cleanupManager.pruneSupersededCheckpoints(new Set())
    } finally {
      await cleanupManager.close()
    }

    expect(await listManagedDatabases(ADMIN_DB_URL, testPrefix)).toEqual([])
  }, 240_000)
})
