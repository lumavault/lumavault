import { access, mkdtemp, rm } from 'node:fs/promises'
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
  OWNER_HOUSEHOLD,
  OWNER_NODE_ID,
  SIGN_IN_NODE_ID,
} from '#/flows/constants'
import { flowTree } from '#/index'
import { createLumaVaultStack } from '#/stack'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ADMIN_DB_URL = process.env.TEST_DATABASE_URL ?? DEFAULT_ADMIN_DATABASE_URL
const E2E_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

const INVITE_NODE_IDS = [
  INVITE_MEMBER_NODE_ID,
  INVITE_ADMIN_NODE_ID,
  INVITE_CANCELED_NODE_ID,
  INVITE_EXPIRED_NODE_ID,
  INVITE_MEMBER_LIMIT_NODE_ID,
] as const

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

describe('household invite and edge-state flows', () => {
  const testPrefix = `lf_i${process.pid % 1000}_`
  let stateDir: string

  beforeAll(async () => {
    stateDir = await mkdtemp(join(tmpdir(), 'lumavault-invites-'))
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

  it('wires all invite flows as parallel children of signed-in-owner', async () => {
    const loaded = await loadFlowTree('src/index.ts', E2E_DIR)
    const graph = buildFlowGraph(loaded.flows)

    expect(graph.roots.map((node) => node.id)).toEqual([OWNER_NODE_ID])
    expect(graph.nodeOrder).toEqual(
      expect.arrayContaining([
        OWNER_NODE_ID,
        SIGN_IN_NODE_ID,
        ...INVITE_NODE_IDS,
      ]),
    )
    expect(
      graph.childrenById.get(OWNER_NODE_ID)?.map((node) => node.id),
    ).toEqual(expect.arrayContaining([SIGN_IN_NODE_ID, ...INVITE_NODE_IDS]))
  }, 30_000)

  it('runs all invite flows in parallel, saves artifacts and checkpoints, and cleans up DBs', async () => {
    const stack = createLumaVaultStack({ adminDatabaseUrl: ADMIN_DB_URL })
    const result = await runFlowTree(
      { stack, flows: flowTree.flows },
      {
        stateDir,
        concurrency: 3,
        dbPrefix: testPrefix,
        installSignalHandlers: false,
      },
    )

    expect(result.manifest.status).toBe('passed')
    expect(result.manifest.nodeOrder).toEqual(
      expect.arrayContaining([
        OWNER_NODE_ID,
        SIGN_IN_NODE_ID,
        ...INVITE_NODE_IDS,
      ]),
    )

    for (const nodeId of [OWNER_NODE_ID, ...INVITE_NODE_IDS]) {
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
      result.manifest.nodes[INVITE_MEMBER_NODE_ID]?.captures.map(
        (c) => c.label,
      ),
    ).toEqual(['pending-member-invite', 'member-invite-preview'])
    expect(
      result.manifest.nodes[INVITE_ADMIN_NODE_ID]?.captures.map((c) => c.label),
    ).toEqual(['pending-admin-invite', 'admin-invite-preview'])
    expect(
      result.manifest.nodes[INVITE_CANCELED_NODE_ID]?.captures.map(
        (c) => c.label,
      ),
    ).toEqual(['invite-canceled-on-household'])
    expect(
      result.manifest.nodes[INVITE_EXPIRED_NODE_ID]?.captures.map(
        (c) => c.label,
      ),
    ).toEqual([])
    expect(
      result.manifest.nodes[INVITE_MEMBER_LIMIT_NODE_ID]?.captures.map(
        (c) => c.label,
      ),
    ).toEqual([
      'invite-member-limit-rpc-error',
      'household-no-seats-remaining',
      'join-household-member-limit-rpc-error',
    ])

    // Verify openLiveSession on invite-member-limit lands directly on /household limit alert.
    let launchedHandle: LiveBrowserHandle | undefined
    const baseAdapter = createLiveBrowserAdapter({ headless: true })
    const inspectingAdapter: ReplayBrowserAdapter = {
      async launchSession(options) {
        launchedHandle = await baseAdapter.launchSession(options)
        return launchedHandle
      },
    }

    const session = await openLiveSession({
      stack: createLumaVaultStack({
        adminDatabaseUrl: ADMIN_DB_URL,
        skipBuild: true,
      }),
      stateDir,
      nodeId: INVITE_MEMBER_LIMIT_NODE_ID,
      headless: true,
      dbPrefix: testPrefix,
      sweepOnStart: false,
      browserAdapter: inspectingAdapter,
    })

    try {
      const snapshot = await session.waitUntilReady()
      expect(snapshot.status).toBe('ready')
      expect(launchedHandle).toBeDefined()
      expect(new URL(launchedHandle!.page.url()).pathname).toBe('/household')
      await launchedHandle!.page
        .getByRole('heading', { name: OWNER_HOUSEHOLD })
        .waitFor({ state: 'visible' })
      await launchedHandle!.page
        .getByText('0 seats remaining')
        .waitFor({ state: 'visible' })
      await launchedHandle!.page
        .getByRole('alert')
        .filter({ hasText: 'No seats remaining' })
        .waitFor({ state: 'visible' })
    } finally {
      await session.stop()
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
  }, 300_000)
})
