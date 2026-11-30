import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ForkManager, ForkManagerOptions } from '#/fork/manager'
import type {
  LoadedCheckpoint,
  RunningBranch,
  StackDefinition,
  VirtualAuthenticatorHandle,
} from '#/fork/types'
import {
  DEFAULT_REPLAY_SLOW_MO_MS,
  defineFlowTree,
  openLiveSession,
  replayNodeFromParent,
  type LiveBrowserHandle,
  type LiveSessionSnapshot,
  type ReplayBrowserAdapter,
  type ReplayBrowserLaunchOptions,
  type StepHudState,
} from '#/index'
import { writeLatestRunPointer, writeRunManifest } from '#/runner/artifacts'
import { buildStepHudInitScript, buildStepHudSyncScript } from '#/replay/hud'
import type { RunManifest } from '#/runner/types'
import type { BrowserContext, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lumaflow-replay-session-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function createDeferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const dummyStack: StackDefinition<{ readonly tag: string }> = {
  async start() {
    return { services: [], handles: { tag: 'unused' } }
  },
}

interface MockHarness {
  readonly events: string[]
  readonly createdManagerOptions: ForkManagerOptions<{ readonly tag: string }>[]
  readonly forkCalls: Array<{ id: string; leaseParent?: boolean }>
  readonly launchCalls: ReplayBrowserLaunchOptions[]
  readonly hudUpdates: StepHudState[]
  readonly authenticatorDetachCount: () => number
  readonly authenticatorAttachCount: () => number
  readonly closeCount: () => number
  readonly triggerUserClose: () => void
  readonly createForkManager: (
    opts: ForkManagerOptions<{ readonly tag: string }>,
  ) => Promise<ForkManager<{ readonly tag: string }>>
  readonly browserAdapter: ReplayBrowserAdapter
  readonly manager: ForkManager<{ readonly tag: string }>
}

function createMockHarness(options?: {
  readonly forkError?: Error
  readonly launchError?: Error
  readonly snapshot?: LoadedCheckpoint['browserState']
}): MockHarness {
  const events: string[] = []
  const createdManagerOptions: ForkManagerOptions<{ readonly tag: string }>[] = []
  const forkCalls: Array<{ id: string; leaseParent?: boolean }> = []
  const launchCalls: ReplayBrowserLaunchOptions[] = []
  const hudUpdates: StepHudState[] = []
  const userCloseListeners = new Set<() => void>()
  let authAttachCount = 0
  let authDetachCount = 0
  let browserCloseCount = 0
  let branchSeq = 0

  const manager: ForkManager<{ readonly tag: string }> = {
    leaseId: 'session-1-mock',
    async initRootCheckpoint() {
      throw new Error('unused')
    },
    async readCheckpoint(id) {
      events.push(`readCheckpoint:${id}`)
      return {
        manifest: {
          id,
          parentId: null,
          createdAt: '2026-01-01T00:00:00.000Z',
          databases: {},
          dirs: {},
          hasBrowserState: Boolean(options?.snapshot),
        },
        ...(options?.snapshot ? { browserState: options.snapshot } : {}),
      }
    },
    async fork(id, forkOpts) {
      forkCalls.push({ id, ...(forkOpts?.leaseParent ? { leaseParent: true } : {}) })
      events.push(`fork:${id}`)
      if (options?.forkError) throw options.forkError
      branchSeq += 1
      const port = 4200 + branchSeq
      const branch: RunningBranch<{ readonly tag: string }> = {
        id: `branch-${branchSeq}`,
        parentCheckpointId: id,
        ports: { portal: port },
        origins: { portal: `http://localhost:${port}` },
        databases: {},
        dirs: {},
        handles: { tag: `branch-${branchSeq}` },
        addCleanup() {},
        addBeforeCheckpoint() {},
      }
      return branch
    },
    async saveCheckpoint() {
      throw new Error('unused')
    },
    async teardownBranch(branch) {
      events.push(`teardownBranch:${branch.id}`)
    },
    async pruneSupersededCheckpoints() {
      throw new Error('unused')
    },
    async close() {
      events.push('forkManager.close')
    },
  }

  const browserAdapter: ReplayBrowserAdapter = {
    async launchSession(launchOpts): Promise<LiveBrowserHandle> {
      launchCalls.push(launchOpts)
      events.push('browser.launch')
      if (options?.launchError) throw options.launchError

      const currentUrl =
        launchOpts.initialUrl ?? launchOpts.origins.portal ?? 'about:blank'
      const fakePage = {
        url: () => currentUrl,
      } as unknown as Page
      const fakeContext = {} as BrowserContext

      return {
        context: fakeContext,
        page: fakePage,
        currentUrl,
        async attachVirtualAuthenticator(): Promise<VirtualAuthenticatorHandle> {
          authAttachCount += 1
          events.push('auth.attach')
          return {
            getCredentials: async () => [],
            async detach() {
              authDetachCount += 1
              events.push('auth.detach')
            },
          }
        },
        async setStepHud(state) {
          hudUpdates.push(state)
        },
        onUserClose(listener) {
          userCloseListeners.add(listener)
          return () => userCloseListeners.delete(listener)
        },
        async close() {
          browserCloseCount += 1
          events.push('browser.close')
        },
      }
    },
  }

  return {
    events,
    createdManagerOptions,
    forkCalls,
    launchCalls,
    hudUpdates,
    authenticatorDetachCount: () => authDetachCount,
    authenticatorAttachCount: () => authAttachCount,
    closeCount: () => browserCloseCount,
    triggerUserClose: () => {
      for (const listener of [...userCloseListeners]) listener()
    },
    async createForkManager(opts) {
      createdManagerOptions.push(opts)
      events.push(`createForkManager:${opts.leaseKind}`)
      return manager
    },
    browserAdapter,
    manager,
  }
}

async function seedManifest(stateDir: string): Promise<void> {
  const manifest: RunManifest = {
    runId: 'r-1',
    rootCheckpointId: 'r-1--root',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    status: 'failed',
    nodeOrder: ['parent', 'child'],
    nodes: {
      parent: {
        id: 'parent',
        parentId: null,
        parentCheckpointId: 'r-1--root',
        checkpointId: 'r-1--node--parent',
        status: 'passed',
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:00:01.000Z',
        durationMs: 100,
        steps: [],
        captures: [],
        artifacts: {},
      },
      child: {
        id: 'child',
        parentId: 'parent',
        parentCheckpointId: 'r-1--node--parent',
        checkpointId: null,
        status: 'failed',
        startedAt: '2026-01-01T00:00:01.000Z',
        finishedAt: '2026-01-01T00:00:02.000Z',
        durationMs: 50,
        error: 'failed step',
        steps: [],
        captures: [],
        artifacts: {},
      },
    },
  }
  await writeRunManifest(stateDir, manifest)
  await writeLatestRunPointer(stateDir, manifest)
}

describe('live replay sessions', () => {
  it('opens an instant-jump session with session leases and closes browser before tearing down branch', async () => {
    const stateDir = makeTempDir()
    await seedManifest(stateDir)
    const harness = createMockHarness()

    const session = await openLiveSession({
      stack: dummyStack,
      stateDir,
      nodeId: 'parent',
      createForkManager: harness.createForkManager,
      browserAdapter: harness.browserAdapter,
    })

    expect(harness.createdManagerOptions).toEqual([
      {
        stateDir,
        stack: dummyStack,
        leaseKind: 'session',
        sweepOnStart: true,
        installSignalHandlers: false,
      },
    ])
    expect(harness.forkCalls).toEqual([
      { id: 'r-1--node--parent', leaseParent: true },
    ])
    expect(harness.launchCalls[0]?.overlay).toBe(false)
    expect(session.getState().status).toBe('ready')
    expect(session.takeOver()).toBe(false)
    expect(session.portalUrl).toBe('http://localhost:4201')

    await Promise.all([session.stop(), session.stop()])
    const finalState = await session.waitUntilClosed()
    expect(finalState.status).toBe('stopped')
    expect(harness.closeCount()).toBe(1)

    const browserCloseIdx = harness.events.indexOf('browser.close')
    const branchTeardownIdx = harness.events.indexOf('teardownBranch:branch-1')
    const managerCloseIdx = harness.events.indexOf('forkManager.close')
    expect(browserCloseIdx).toBeGreaterThan(-1)
    expect(browserCloseIdx).toBeLessThan(branchTeardownIdx)
    expect(branchTeardownIdx).toBeLessThan(managerCloseIdx)
  })

  it('triggers idempotent teardown when the user closes the browser window', async () => {
    const stateDir = makeTempDir()
    const harness = createMockHarness()

    const session = await openLiveSession({
      stack: dummyStack,
      stateDir,
      checkpointId: 'cp-direct',
      createForkManager: harness.createForkManager,
      browserAdapter: harness.browserAdapter,
    })

    harness.triggerUserClose()
    harness.triggerUserClose()
    const finalState = await session.waitUntilClosed()
    expect(finalState.status).toBe('stopped')
    expect(harness.closeCount()).toBe(1)
  })

  it('cleans up branch and owned ForkManager if browser launch fails on startup', async () => {
    const stateDir = makeTempDir()
    const harness = createMockHarness({
      launchError: new Error('chromium failed to start'),
    })

    await expect(
      openLiveSession({
        stack: dummyStack,
        stateDir,
        checkpointId: 'cp-direct',
        createForkManager: harness.createForkManager,
        browserAdapter: harness.browserAdapter,
      }),
    ).rejects.toThrow(/chromium failed to start/)

    expect(harness.events).toContain('teardownBranch:branch-1')
    expect(harness.events).toContain('forkManager.close')
  })

  it('runs step replay with slowMo, synthetic captures, memoized authenticator, and between-step takeOver', async () => {
    const stateDir = makeTempDir()
    await seedManifest(stateDir)
    const harness = createMockHarness()

    const step1Started = createDeferred()
    const releaseStep1 = createDeferred()
    const executedSteps: string[] = []
    const capturedLabels: string[] = []

    const tree = defineFlowTree({
      stack: dummyStack,
      flows: [
        { id: 'parent', steps: [{ name: 'seed', run() {} }] },
        {
          id: 'child',
          parent: 'parent',
          steps: [
            {
              name: 'step-one',
              async run(ctx) {
                executedSteps.push('step-one')
                const a1 = await ctx.ensureVirtualAuthenticator()
                const a2 = await ctx.ensureVirtualAuthenticator()
                expect(a1).toBe(a2)
                const cap = await ctx.capture('Before Handover')
                capturedLabels.push(cap.slug)
                expect(cap.viewportScreenshot).toBe('')
                await expect(ctx.capture('   ')).rejects.toThrow(/non-empty/)
                step1Started.resolve()
                await releaseStep1.promise
              },
            },
            {
              name: 'step-two',
              run() {
                executedSteps.push('step-two')
              },
            },
            {
              name: 'step-three',
              run() {
                executedSteps.push('step-three')
              },
            },
          ],
        },
      ],
    })

    const snapshots: LiveSessionSnapshot[] = []
    const session = await replayNodeFromParent({
      tree,
      nodeId: 'child',
      stateDir,
      createForkManager: harness.createForkManager,
      browserAdapter: harness.browserAdapter,
      onStateChange: (s) => snapshots.push(s),
    })

    expect(harness.launchCalls[0]?.slowMoMs).toBe(DEFAULT_REPLAY_SLOW_MO_MS)
    expect(harness.launchCalls[0]?.overlay).toBe(true)

    await step1Started.promise
    expect(session.getState().status).toBe('stepping')
    expect(session.getState().currentStep).toBe('step-one')

    // Request handover while step-one is running; step-one finishes, steps 2-3 skip.
    expect(session.takeOver()).toBe(true)
    expect(session.takeOver()).toBe(false)
    releaseStep1.resolve()

    const readyState = await session.waitUntilReady()
    expect(readyState.status).toBe('handed-over')
    expect(readyState.currentStep).toBeNull()
    expect(executedSteps).toEqual(['step-one'])
    expect(readyState.completedSteps.map((s) => [s.name, s.status])).toEqual([
      ['step-one', 'passed'],
      ['step-two', 'skipped'],
      ['step-three', 'skipped'],
    ])
    expect(capturedLabels).toEqual(['01-before-handover'])
    expect(existsSync(join(stateDir, 'runs', 'r-1', 'nodes', 'child'))).toBe(
      false,
    )
    expect(harness.authenticatorAttachCount()).toBe(1)
    expect(harness.hudUpdates.at(-1)?.active).toBe(false)
    // Browser stays open after handover until stop() is called.
    expect(harness.closeCount()).toBe(0)

    await session.stop()
    expect(harness.authenticatorDetachCount()).toBe(1)
    expect(harness.closeCount()).toBe(1)
    expect(snapshots.at(-1)?.status).toBe('stopped')
  })

  it('supports HUD onTakeOver callback and preserves browser in error state on step failure', async () => {
    const stateDir = makeTempDir()
    await seedManifest(stateDir)

    const harness1 = createMockHarness()
    const stepReady = createDeferred()
    const releaseStep = createDeferred()
    const treeTakeOver = defineFlowTree({
      stack: dummyStack,
      flows: [
        {
          id: 'child',
          steps: [
            {
              name: 'first',
              async run() {
                stepReady.resolve()
                await releaseStep.promise
              },
            },
            { name: 'second', run() {} },
          ],
        },
      ],
    })

    const hudSession = await replayNodeFromParent({
      tree: treeTakeOver,
      nodeId: 'child',
      checkpointId: 'cp-parent',
      slowMoMs: 0,
      stateDir,
      forkManager: harness1.manager,
      browserAdapter: harness1.browserAdapter,
    })

    expect(harness1.launchCalls[0]?.slowMoMs).toBe(0)
    await stepReady.promise
    harness1.hudUpdates.find((u) => u.active)?.onTakeOver?.()
    releaseStep.resolve()
    const handedOver = await hudSession.waitUntilReady()
    expect(handedOver.status).toBe('handed-over')
    await hudSession.stop()
    expect(harness1.events).not.toContain('forkManager.close')

    const harness2 = createMockHarness()
    const failingTree = defineFlowTree({
      stack: dummyStack,
      flows: [
        {
          id: 'child',
          steps: [
            {
              name: 'broken-step',
              run() {
                throw new Error('assertion boom')
              },
            },
            { name: 'never-runs', run() {} },
          ],
        },
      ],
    })

    const errorSession = await replayNodeFromParent({
      tree: failingTree,
      nodeId: 'child',
      checkpointId: 'cp-parent',
      stateDir,
      createForkManager: harness2.createForkManager,
      browserAdapter: harness2.browserAdapter,
    })

    const errState = await errorSession.waitUntilReady()
    expect(errState.status).toBe('error')
    expect(errState.error).toBe('assertion boom')
    expect(errState.completedSteps.map((s) => [s.name, s.status])).toEqual([
      ['broken-step', 'failed'],
      ['never-runs', 'skipped'],
    ])
    expect(harness2.hudUpdates.at(-1)?.active).toBe(false)
    // Browser and branch remain open in error state for DevTools inspection until stop().
    expect(harness2.closeCount()).toBe(0)
    expect(harness2.events).not.toContain('teardownBranch:branch-1')

    await errorSession.stop()
    expect(harness2.closeCount()).toBe(1)
    expect(harness2.events).toContain('teardownBranch:branch-1')
  })

  it('builds a plain-JS HUD init script with zero __name helpers and isolates throwing onStateChange subscribers', async () => {
    const initScript = buildStepHudInitScript()
    const syncScript = buildStepHudSyncScript({
      active: true,
      stepName: 'step "quoted"',
      seq: 1,
    })

    expect(initScript).not.toContain('__name')
    expect(syncScript).not.toContain('__name')
    expect(initScript).toContain("attachShadow({ mode: 'closed' })")
    expect(initScript).toContain('aria-hidden')
    expect(initScript).toContain('window !== window.top')
    expect(initScript).toContain('el.style.cssText = css')
    expect(() => new Function(initScript)).not.toThrow()
    expect(() => new Function(syncScript)).not.toThrow()

    const stateDir = makeTempDir()
    const harness = createMockHarness()
    const tree = defineFlowTree({
      stack: dummyStack,
      flows: [
        {
          id: 'child',
          steps: [{ name: 'ok-step', run() {} }],
        },
      ],
    })

    const session = await replayNodeFromParent({
      tree,
      nodeId: 'child',
      checkpointId: 'cp-parent',
      slowMoMs: 0,
      stateDir,
      createForkManager: harness.createForkManager,
      browserAdapter: harness.browserAdapter,
      onStateChange() {
        throw new Error('subscriber failure')
      },
    })

    session.onStateChange(() => {
      throw new Error('late subscriber failure')
    })

    const ready = await session.waitUntilReady()
    expect(ready.status).toBe('ready')
    await session.stop()
    const closed = await session.waitUntilClosed()
    expect(closed.status).toBe('stopped')
  })
})
