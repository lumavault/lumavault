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
  OWNER_HOUSEHOLD,
  OWNER_NAME,
  OWNER_NODE_ID,
  SIGN_IN_NODE_ID,
} from '#/flows/constants'
import { flowTree } from '#/index'
import { createLumaVaultStack } from '#/stack'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ADMIN_DB_URL = process.env.TEST_DATABASE_URL ?? DEFAULT_ADMIN_DATABASE_URL
const E2E_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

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

describe('setup and password sign-in flows', () => {
  const testPrefix = `lf_f${process.pid % 1000}_`
  let stateDir: string

  beforeAll(async () => {
    stateDir = await mkdtemp(join(tmpdir(), 'lumavault-flows-'))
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

  it('loads the entrypoint tree and resolves signed-in-owner -> sign-in', async () => {
    const loaded = await loadFlowTree('src/index.ts', E2E_DIR)
    const graph = buildFlowGraph(loaded.flows)
    expect(graph.nodeOrder).toEqual(
      expect.arrayContaining([OWNER_NODE_ID, SIGN_IN_NODE_ID]),
    )
    expect(graph.roots.map((node) => node.id)).toEqual([OWNER_NODE_ID])
    expect(
      graph.childrenById.get(OWNER_NODE_ID)?.map((node) => node.id),
    ).toEqual(expect.arrayContaining([SIGN_IN_NODE_ID]))
  }, 30_000)

  it('runs setup -> sign-in green, saves artifacts, and opens signed-in-owner live on /', async () => {
    const stack = createLumaVaultStack({ adminDatabaseUrl: ADMIN_DB_URL })
    const result = await runFlowTree(
      { stack, flows: flowTree.flows },
      {
        stateDir,
        filter: SIGN_IN_NODE_ID,
        dbPrefix: testPrefix,
        installSignalHandlers: false,
      },
    )

    expect(result.manifest.status).toBe('passed')
    expect(result.manifest.nodeOrder).toEqual([OWNER_NODE_ID, SIGN_IN_NODE_ID])

    const ownerResult = result.manifest.nodes[OWNER_NODE_ID]
    const signInResult = result.manifest.nodes[SIGN_IN_NODE_ID]
    expect(ownerResult?.status).toBe('passed')
    expect(signInResult?.status).toBe('passed')
    expect(ownerResult?.checkpointId).toBeTruthy()
    expect(signInResult?.checkpointId).toBeTruthy()

    await assertFileExists(
      join(stateDir, 'checkpoints', ownerResult!.checkpointId!, 'manifest.json'),
    )
    await assertFileExists(
      join(stateDir, 'checkpoints', ownerResult!.checkpointId!, 'browser.json'),
    )
    await assertFileExists(
      join(stateDir, 'checkpoints', signInResult!.checkpointId!, 'manifest.json'),
    )
    await assertFileExists(
      join(stateDir, 'checkpoints', signInResult!.checkpointId!, 'browser.json'),
    )

    for (const nodeResult of [ownerResult!, signInResult!]) {
      await assertRunArtifactExists(
        result.runDir,
        nodeResult.artifacts.viewportScreenshot,
      )
      await assertRunArtifactExists(
        result.runDir,
        nodeResult.artifacts.fullPageScreenshot,
      )
      await assertRunArtifactExists(
        result.runDir,
        nodeResult.artifacts.a11ySnapshot,
      )
      await assertRunArtifactExists(result.runDir, nodeResult.artifacts.trace)
    }

    expect(ownerResult?.captures.map((c) => c.label)).toEqual([
      'weak-password-validation',
      'password-mismatch-validation',
    ])
    expect(signInResult?.captures.map((c) => c.label)).toEqual([
      'wrong-password-error',
    ])

    for (const capture of [
      ...(ownerResult?.captures ?? []),
      ...(signInResult?.captures ?? []),
    ]) {
      await assertRunArtifactExists(result.runDir, capture.viewportScreenshot)
      await assertRunArtifactExists(result.runDir, capture.fullPageScreenshot)
      await assertRunArtifactExists(result.runDir, capture.a11ySnapshot)
    }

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
      nodeId: OWNER_NODE_ID,
      headless: true,
      dbPrefix: testPrefix,
      sweepOnStart: false,
      browserAdapter: inspectingAdapter,
    })

    try {
      const snapshot = await session.waitUntilReady()
      expect(snapshot.status).toBe('ready')
      expect(session.portalUrl).toBeTruthy()
      expect(launchedHandle).toBeDefined()

      expect(new URL(launchedHandle!.page.url()).pathname).toBe('/')
      await launchedHandle!.page
        .getByRole('heading', { name: OWNER_HOUSEHOLD })
        .waitFor({ state: 'visible' })
      await launchedHandle!.page
        .getByText(`Signed in as ${OWNER_NAME} (Owner)`)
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
  }, 240_000)
})
