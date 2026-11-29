import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLease, saveLease } from '#/fork/lease'
import {
  createForkManager,
  defineFlow,
  defineFlowTree,
  latestRunPointerPath,
  listCheckpointManifests,
  nodeCheckpointIdForRun,
  readLatestRunManifest,
  readRunManifest,
  rootCheckpointIdForRun,
  runFlowTree,
  type ForkManager,
  type LatestRunPointer,
  type RunnerBrowserAdapter,
  type StackDefinition,
  type VirtualAuthenticatorCredential,
  type VirtualAuthenticatorHandle,
} from '#/index'
import type { BrowserContext, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lumaflow-runner-'))
  tempDirs.push(dir)
  return dir
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

interface FakeAdapterState {
  attachCount: number
  closedContexts: number
  adapterClosed: boolean
  restoredUrls: string[]
  traceGroups: string[]
}

function createFakeBrowserAdapter(options?: {
  readonly credentials?: VirtualAuthenticatorCredential[]
}): {
  adapter: RunnerBrowserAdapter
  state: FakeAdapterState
} {
  const state: FakeAdapterState = {
    attachCount: 0,
    closedContexts: 0,
    adapterClosed: false,
    restoredUrls: [],
    traceGroups: [],
  }

  const adapter: RunnerBrowserAdapter = {
    async createSession({ checkpoint, origins }) {
      const appOrigin = origins.app ?? 'http://localhost:3000'
      let currentUrl = checkpoint.browserState?.currentUrl
        ? checkpoint.browserState.currentUrl.replace(
            '{{origin:app}}',
            appOrigin,
          )
        : 'about:blank'
      if (checkpoint.browserState) {
        state.restoredUrls.push(currentUrl)
      }

      const restoredCreds = checkpoint.browserState?.authenticator?.credentials
      let restoredAuth: VirtualAuthenticatorHandle | undefined
      if (restoredCreds) {
        restoredAuth = {
          async getCredentials() {
            return restoredCreds.map((cred) => ({ ...cred }))
          },
          async detach() {},
        }
      }

      const tracing = {
        async start() {},
        async group(name: string) {
          state.traceGroups.push(name)
          return { [Symbol.dispose]() {} }
        },
        async groupEnd() {},
        async stop(stopOptions?: { path?: string }) {
          if (stopOptions?.path) {
            await writeFile(stopOptions.path, Buffer.from('PK\x03\x04fake-zip'))
          }
        },
      }

      const context = {
        tracing,
        async storageState() {
          return {
            cookies: [],
            origins: [
              {
                origin: appOrigin,
                localStorage: [{ name: 'visited', value: currentUrl }],
              },
            ],
          }
        },
        pages() {
          return []
        },
        async close() {
          state.closedContexts += 1
        },
      } as unknown as BrowserContext

      const page = {
        url() {
          return currentUrl
        },
        async goto(url: string) {
          currentUrl = url
          return null
        },
        async screenshot(screenshotOptions?: {
          path?: string
          fullPage?: boolean
        }) {
          const tag = screenshotOptions?.fullPage ? 'full-page' : 'viewport'
          const data = Buffer.from(`fake-png:${tag}:${currentUrl}`)
          if (screenshotOptions?.path) {
            await writeFile(screenshotOptions.path, data)
          }
          return data
        },
        async ariaSnapshotJSON() {
          return [{ role: 'document', name: currentUrl }]
        },
      } as unknown as Page

      return {
        context,
        page,
        ...(checkpoint.browserState ? { initialUrl: currentUrl } : {}),
        ...(restoredAuth ? { authenticator: restoredAuth } : {}),
      }
    },
    async attachVirtualAuthenticator() {
      state.attachCount += 1
      const creds = options?.credentials ?? [
        {
          credentialId: 'cred-1',
          isResidentCredential: true,
          rpId: 'localhost',
          privateKey: 'pk-1',
          signCount: 1,
        },
      ]
      return {
        async getCredentials() {
          return creds.map((cred) => ({ ...cred }))
        },
        async detach() {},
      }
    },
    async close() {
      state.adapterClosed = true
    },
  }

  return { adapter, state }
}

describe('flow tree executor', () => {
  it('runs a branching tree with bounded concurrency, isolates branches, and avoids root checkpoint collisions', async () => {
    const stateDir = await makeTempDir()
    let activeBranches = 0
    let maxActiveBranches = 0
    const seenPorts = new Map<string, number>()

    const stack: StackDefinition<{ dataDir: string; appUrl: string }> = {
      dirs: ['data'],
      ports: ['app'],
      async start(ctx) {
        activeBranches += 1
        maxActiveBranches = Math.max(maxActiveBranches, activeBranches)
        let stopped = false
        return {
          services: [
            {
              name: 'fake-app',
              async stop() {
                if (!stopped) {
                  stopped = true
                  activeBranches -= 1
                }
              },
            },
          ],
          handles: {
            dataDir: ctx.dirs.data!,
            appUrl: ctx.origins.app!,
          },
        }
      },
    }

    const children = ['c1', 'c2', 'c3', 'c4', 'c5']
    const tree = defineFlowTree({
      stack,
      flows: [
        {
          id: 'root',
          title: 'Root Setup',
          steps: [
            {
              name: 'seed state',
              async run({ page, branch }) {
                await page.goto(`${branch.handles.appUrl}/seeded`)
                await writeFile(
                  join(branch.handles.dataDir, 'seed.txt'),
                  'from-root',
                  'utf8',
                )
              },
            },
          ],
        },
        ...children.map((id) =>
          defineFlow<{ dataDir: string; appUrl: string }>({
            id,
            parent: 'root',
            steps: [
              {
                name: `work-${id}`,
                async run({ page, branch }) {
                  seenPorts.set(id, branch.ports.app!)
                  const inherited = await readFile(
                    join(branch.handles.dataDir, 'seed.txt'),
                    'utf8',
                  )
                  expect(inherited).toBe('from-root')
                  expect(page.url()).toBe(`${branch.handles.appUrl}/seeded`)
                  await writeFile(
                    join(branch.handles.dataDir, 'seed.txt'),
                    `from-${id}`,
                    'utf8',
                  )
                  await new Promise((resolve) => setTimeout(resolve, 25))
                },
              },
            ],
          }),
        ),
      ],
    })

    const fake = createFakeBrowserAdapter()
    const result = await runFlowTree(tree, {
      stateDir,
      runId: 'run-concurrency',
      concurrency: 2,
      installSignalHandlers: false,
      createBrowserAdapter: async () => fake.adapter,
    })

    expect(result.manifest.status).toBe('passed')
    expect(result.manifest.rootCheckpointId).toBe(
      rootCheckpointIdForRun('run-concurrency'),
    )
    expect(result.manifest.nodeOrder).toEqual(['root', ...children])
    expect(maxActiveBranches).toBe(2)
    expect(activeBranches).toBe(0)
    expect(fake.state.adapterClosed).toBe(true)
    expect(seenPorts.size).toBe(5)

    const rootResult = result.manifest.nodes.root!
    expect(rootResult.status).toBe('passed')
    expect(rootResult.title).toBe('Root Setup')
    expect(rootResult.parentCheckpointId).toBe('run-concurrency--root')
    expect(rootResult.checkpointId).toBe(
      nodeCheckpointIdForRun('run-concurrency', 'root'),
    )
    expect(rootResult.artifacts.viewportScreenshot).toBe(
      'nodes/root/viewport.png',
    )
    expect(rootResult.artifacts.fullPageScreenshot).toBe(
      'nodes/root/full-page.png',
    )
    expect(rootResult.artifacts.a11ySnapshot).toBe('nodes/root/a11y.json')
    expect(rootResult.artifacts.trace).toBe('nodes/root/trace.zip')

    for (const childId of children) {
      const child = result.manifest.nodes[childId]!
      expect(child.status).toBe('passed')
      expect(child.parentCheckpointId).toBe(rootResult.checkpointId)
      expect(child.checkpointId).toBe(
        nodeCheckpointIdForRun('run-concurrency', childId),
      )
      expect(
        await pathExists(
          join(result.runDir, child.artifacts.viewportScreenshot!),
        ),
      ).toBe(true)
      expect(
        await pathExists(join(result.runDir, child.artifacts.trace!)),
      ).toBe(true)
    }

    const diskManifest = await readRunManifest(stateDir, 'run-concurrency')
    expect(diskManifest).toEqual(result.manifest)
    const latestManifest = await readLatestRunManifest(stateDir)
    expect(latestManifest.runId).toBe('run-concurrency')
  })

  it('isolates failures to descendants, records failure artifacts, and lets sibling branches pass', async () => {
    const stateDir = await makeTempDir()
    const ranNodes: string[] = []

    const stack: StackDefinition<{ appUrl: string }> = {
      ports: ['app'],
      async start(ctx) {
        return {
          services: [],
          handles: { appUrl: ctx.origins.app! },
        }
      },
    }

    const tree = defineFlowTree({
      stack,
      flows: [
        {
          id: 'setup',
          steps: [
            {
              name: 'boot',
              async run({ page, branch }) {
                ranNodes.push('setup')
                await page.goto(`${branch.handles.appUrl}/home`)
              },
            },
          ],
        },
        {
          id: 'sibling-fail',
          parent: 'setup',
          steps: [
            {
              name: 'capture before error',
              async run({ capture }) {
                ranNodes.push('sibling-fail')
                await capture('Before Boom!')
              },
            },
            {
              name: 'boom step',
              run() {
                throw new Error('expected confirmation banner')
              },
            },
            {
              name: 'never reached',
              run() {
                ranNodes.push('never-reached')
              },
            },
          ],
        },
        {
          id: 'skipped-child',
          parent: 'sibling-fail',
          steps: [
            {
              name: 'child step',
              run() {
                ranNodes.push('skipped-child')
              },
            },
          ],
        },
        {
          id: 'skipped-grandchild',
          parent: 'skipped-child',
          steps: [
            {
              name: 'grandchild step',
              run() {
                ranNodes.push('skipped-grandchild')
              },
            },
          ],
        },
        {
          id: 'sibling-pass',
          parent: 'setup',
          steps: [
            {
              name: 'ok step',
              async run({ page, branch }) {
                ranNodes.push('sibling-pass')
                await page.goto(`${branch.handles.appUrl}/ok`)
              },
            },
          ],
        },
      ],
    })

    const fake = createFakeBrowserAdapter()
    const completedIds: string[] = []
    const result = await runFlowTree(tree, {
      stateDir,
      runId: 'run-failure',
      concurrency: 2,
      installSignalHandlers: false,
      createBrowserAdapter: async () => fake.adapter,
      onNodeComplete: (node) => completedIds.push(`${node.id}:${node.status}`),
    })

    expect(result.manifest.status).toBe('failed')
    expect(result.pruneResult).toBeUndefined()
    expect(ranNodes).toEqual(
      expect.arrayContaining(['setup', 'sibling-fail', 'sibling-pass']),
    )
    expect(ranNodes).not.toContain('never-reached')
    expect(ranNodes).not.toContain('skipped-child')
    expect(ranNodes).not.toContain('skipped-grandchild')

    const failed = result.manifest.nodes['sibling-fail']!
    expect(failed.status).toBe('failed')
    expect(failed.checkpointId).toBeNull()
    expect(failed.parentCheckpointId).toBe(
      nodeCheckpointIdForRun('run-failure', 'setup'),
    )
    expect(failed.error).toBe('expected confirmation banner')
    expect(failed.steps.map((s) => s.status)).toEqual([
      'passed',
      'failed',
      'skipped',
    ])
    expect(failed.steps[1]?.error).toBe('expected confirmation banner')
    expect(failed.captures).toHaveLength(1)
    expect(failed.captures[0]?.slug).toBe('01-before-boom')
    expect(
      await pathExists(join(result.runDir, failed.captures[0]!.a11ySnapshot)),
    ).toBe(true)
    expect(
      await pathExists(
        join(result.runDir, failed.artifacts.viewportScreenshot!),
      ),
    ).toBe(true)
    expect(
      await pathExists(
        join(result.runDir, failed.artifacts.fullPageScreenshot!),
      ),
    ).toBe(true)
    expect(
      await pathExists(join(result.runDir, failed.artifacts.a11ySnapshot!)),
    ).toBe(true)
    expect(await pathExists(join(result.runDir, failed.artifacts.trace!))).toBe(
      true,
    )

    const skippedChild = result.manifest.nodes['skipped-child']!
    expect(skippedChild.status).toBe('skipped')
    expect(skippedChild.checkpointId).toBeNull()
    expect(skippedChild.parentCheckpointId).toBeNull()
    expect(skippedChild.steps[0]?.status).toBe('skipped')

    const skippedGrand = result.manifest.nodes['skipped-grandchild']!
    expect(skippedGrand.status).toBe('skipped')

    const siblingPass = result.manifest.nodes['sibling-pass']!
    expect(siblingPass.status).toBe('passed')
    expect(siblingPass.checkpointId).toBe(
      nodeCheckpointIdForRun('run-failure', 'sibling-pass'),
    )

    expect(completedIds).toContain('skipped-child:skipped')
    expect(completedIds).toContain('skipped-grandchild:skipped')
    expect(completedIds).toContain('sibling-pass:passed')
  })

  it('captures ordered mid-flow snapshots and lazily attaches and propagates virtual authenticators', async () => {
    const stateDir = await makeTempDir()
    const stack: StackDefinition<{ appUrl: string }> = {
      ports: ['app'],
      async start(ctx) {
        return { services: [], handles: { appUrl: ctx.origins.app! } }
      },
    }

    let childSawRestoredCredentials = 0
    const tree = defineFlowTree({
      stack,
      flows: [
        {
          id: 'register-passkey',
          steps: [
            {
              name: 'enroll and capture',
              async run({ page, branch, capture, ensureVirtualAuthenticator }) {
                await page.goto(`${branch.handles.appUrl}/account`)
                const firstCapture = await capture('Validation Error')
                const secondCapture = await capture('Validation Error')
                expect(firstCapture.slug).toBe('01-validation-error')
                expect(secondCapture.slug).toBe('02-validation-error')

                // Calling ensureVirtualAuthenticator twice reuses the single attached instance.
                const [authA, authB] = await Promise.all([
                  ensureVirtualAuthenticator(),
                  ensureVirtualAuthenticator(),
                ])
                expect(authA).toBe(authB)
              },
            },
          ],
        },
        {
          id: 'sign-in-passkey',
          parent: 'register-passkey',
          steps: [
            {
              name: 'reuse restored authenticator',
              async run({ ensureVirtualAuthenticator }) {
                const auth = await ensureVirtualAuthenticator()
                const creds = await auth.getCredentials()
                childSawRestoredCredentials = creds.length
              },
            },
          ],
        },
      ],
    })

    const fake = createFakeBrowserAdapter()
    const result = await runFlowTree(tree, {
      stateDir,
      runId: 'run-auth',
      installSignalHandlers: false,
      createBrowserAdapter: async () => fake.adapter,
    })

    expect(result.manifest.status).toBe('passed')
    // Attached once in register-passkey, restored from checkpoint in sign-in-passkey without re-attaching.
    expect(fake.state.attachCount).toBe(1)
    expect(childSawRestoredCredentials).toBe(1)
    expect(result.manifest.nodes['register-passkey']?.captures).toHaveLength(2)
  })

  it('executes only the target ancestor chain when filter is provided', async () => {
    const stateDir = await makeTempDir()
    const executed: string[] = []
    const stack: StackDefinition = {
      ports: ['app'],
      async start() {
        return { services: [], handles: {} }
      },
    }

    const tree = defineFlowTree({
      stack,
      flows: [
        {
          id: 'root',
          steps: [{ name: 's', run: () => void executed.push('root') }],
        },
        {
          id: 'branch-a',
          parent: 'root',
          steps: [{ name: 's', run: () => void executed.push('branch-a') }],
        },
        {
          id: 'leaf-a1',
          parent: 'branch-a',
          steps: [{ name: 's', run: () => void executed.push('leaf-a1') }],
        },
        {
          id: 'leaf-a2',
          parent: 'branch-a',
          steps: [{ name: 's', run: () => void executed.push('leaf-a2') }],
        },
        {
          id: 'branch-b',
          parent: 'root',
          steps: [{ name: 's', run: () => void executed.push('branch-b') }],
        },
      ],
    })

    const fake = createFakeBrowserAdapter()
    const result = await runFlowTree(tree, {
      stateDir,
      runId: 'run-filter',
      filter: 'leaf-a1',
      installSignalHandlers: false,
      createBrowserAdapter: async () => fake.adapter,
    })

    expect(result.manifest.status).toBe('passed')
    expect(result.manifest.targetFilter).toEqual(['leaf-a1'])
    expect(executed).toEqual(['root', 'branch-a', 'leaf-a1'])
    expect(result.manifest.nodeOrder).toEqual(['root', 'branch-a', 'leaf-a1'])
  })

  it('prunes superseded checkpoints only after a clean passing run and respects live session leases', async () => {
    const stateDir = await makeTempDir()
    const stack: StackDefinition = {
      ports: ['app'],
      async start() {
        return { services: [], handles: {} }
      },
    }

    let shouldFailLeaf = false
    const tree = defineFlowTree({
      stack,
      flows: [
        {
          id: 'setup',
          steps: [{ name: 'setup', run: () => {} }],
        },
        {
          id: 'leaf',
          parent: 'setup',
          steps: [
            {
              name: 'leaf',
              run() {
                if (shouldFailLeaf) throw new Error('leaf broke')
              },
            },
          ],
        },
      ],
    })

    // Run 1: clean passing run establishes baseline checkpoints.
    const run1 = await runFlowTree(tree, {
      stateDir,
      runId: 'run-1',
      installSignalHandlers: false,
      createBrowserAdapter: async () => createFakeBrowserAdapter().adapter,
    })
    expect(run1.manifest.status).toBe('passed')
    const run1LeafCheckpoint = run1.manifest.nodes.leaf!.checkpointId!
    const run1SetupCheckpoint = run1.manifest.nodes.setup!.checkpointId!

    // Simulate an active live replay session leasing run-1's leaf checkpoint.
    const liveLease = await createLease(stateDir, 'session', process.pid)
    await saveLease(stateDir, {
      ...liveLease,
      checkpoints: [run1LeafCheckpoint],
    })

    // Run 2: partial failure must NOT prune run-1's checkpoints.
    shouldFailLeaf = true
    const run2 = await runFlowTree(tree, {
      stateDir,
      runId: 'run-2',
      installSignalHandlers: false,
      createBrowserAdapter: async () => createFakeBrowserAdapter().adapter,
    })
    expect(run2.manifest.status).toBe('failed')
    const afterFailIds = (await listCheckpointManifests(stateDir)).map(
      (m) => m.id,
    )
    expect(afterFailIds).toContain(run1SetupCheckpoint)
    expect(afterFailIds).toContain(run1LeafCheckpoint)

    // Run 3: root init failure must throw, preserve latest.json, and NOT prune anything.
    const pointerBeforeRootFail = JSON.parse(
      await readFile(latestRunPointerPath(stateDir), 'utf8'),
    ) as LatestRunPointer
    await expect(
      runFlowTree(tree, {
        stateDir,
        runId: 'run-3',
        installSignalHandlers: false,
        createForkManager: async (opts) => {
          const real = await createForkManager(opts)
          const wrapped: ForkManager = {
            ...real,
            async initRootCheckpoint() {
              throw new Error('root init boom')
            },
          }
          return wrapped
        },
        createBrowserAdapter: async () => createFakeBrowserAdapter().adapter,
      }),
    ).rejects.toThrow('root init boom')

    const pointerAfterRootFail = JSON.parse(
      await readFile(latestRunPointerPath(stateDir), 'utf8'),
    ) as LatestRunPointer
    expect(pointerAfterRootFail).toEqual(pointerBeforeRootFail)
    const afterRootFailIds = (await listCheckpointManifests(stateDir)).map(
      (m) => m.id,
    )
    expect(afterRootFailIds).toContain(run1SetupCheckpoint)

    // Run 4: clean passing run prunes unleased old checkpoints while keeping leased ones.
    shouldFailLeaf = false
    const run4 = await runFlowTree(tree, {
      stateDir,
      runId: 'run-4',
      installSignalHandlers: false,
      createBrowserAdapter: async () => createFakeBrowserAdapter().adapter,
    })
    expect(run4.manifest.status).toBe('passed')
    expect(run4.pruneResult?.prunedCheckpoints).toContain(run1SetupCheckpoint)
    expect(run4.pruneResult?.skippedLeasedCheckpoints).toContain(
      run1LeafCheckpoint,
    )

    const finalIds = (await listCheckpointManifests(stateDir)).map((m) => m.id)
    expect(finalIds).not.toContain(run1SetupCheckpoint)
    expect(finalIds).toContain(run1LeafCheckpoint)
    expect(finalIds).toContain(run4.manifest.rootCheckpointId)
    expect(finalIds).toContain(run4.manifest.nodes.setup!.checkpointId)
    expect(finalIds).toContain(run4.manifest.nodes.leaf!.checkpointId)
  })

  it('rejects invalid concurrency and non-empty trees missing a stack', async () => {
    const stateDir = await makeTempDir()

    await expect(
      runFlowTree({ flows: [] }, { stateDir, concurrency: 0 }),
    ).rejects.toThrow(/positive integer/)

    await expect(
      runFlowTree(
        { flows: [{ id: 'a', steps: [{ name: 's', run: () => {} }] }] },
        { stateDir },
      ),
    ).rejects.toThrow(/must define a stack/)

    const empty = await runFlowTree({ flows: [] }, { stateDir, runId: 'empty' })
    expect(empty.manifest.status).toBe('passed')
    expect(empty.manifest.nodeOrder).toEqual([])
  })

  it('marks a node failed with null checkpointId and skips descendants if saveCheckpoint fails', async () => {
    const stateDir = await makeTempDir()
    const stack: StackDefinition = {
      ports: ['app'],
      async start() {
        return { services: [], handles: {} }
      },
    }

    const tree = defineFlowTree({
      stack,
      flows: [
        {
          id: 'broken-save',
          steps: [
            {
              name: 'register failing beforeCheckpoint hook',
              run({ branch }) {
                branch.addBeforeCheckpoint(() => {
                  throw new Error('flush failed before checkpoint')
                })
              },
            },
          ],
        },
        {
          id: 'child',
          parent: 'broken-save',
          steps: [{ name: 'should skip', run: () => {} }],
        },
      ],
    })

    const fake = createFakeBrowserAdapter()
    const result = await runFlowTree(tree, {
      stateDir,
      runId: 'run-save-fail',
      installSignalHandlers: false,
      createBrowserAdapter: async () => fake.adapter,
    })

    expect(result.manifest.status).toBe('failed')
    const node = result.manifest.nodes['broken-save']!
    expect(node.status).toBe('failed')
    expect(node.checkpointId).toBeNull()
    expect(node.error).toBe('flush failed before checkpoint')
    expect(node.steps[0]?.status).toBe('passed')
    expect(node.artifacts.trace).toBe('nodes/broken-save/trace.zip')
    expect(result.manifest.nodes.child?.status).toBe('skipped')
    expect(fake.state.closedContexts).toBe(1)
  })
})
