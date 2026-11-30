import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ForkManager, ForkManagerOptions } from '#/fork/manager'
import type { RunningBranch, StackDefinition } from '#/fork/types'
import {
  createLiveSessionManager,
  defineFlowTree,
  type LiveBrowserHandle,
  type LiveSessionSnapshot,
  type ReplayBrowserAdapter,
} from '#/index'
import type { BrowserContext, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lumaflow-replay-mgr-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

const dummyStack: StackDefinition<{ readonly id: number }> = {
  async start() {
    return { services: [], handles: { id: 1 } }
  },
}

describe('live session manager', () => {
  it('shares one ForkManager across concurrent sessions and cleans up on close', async () => {
    const stateDir = makeTempDir()
    const createdOptions: ForkManagerOptions<{ readonly id: number }>[] = []
    let forkManagerCloseCount = 0
    const tornDownBranches: string[] = []
    let branchSeq = 0
    const userClosers: Array<() => void> = []

    const createForkManager = async (
      opts: ForkManagerOptions<{ readonly id: number }>,
    ): Promise<ForkManager<{ readonly id: number }>> => {
      createdOptions.push(opts)
      return {
        leaseId: 'session-shared',
        async initRootCheckpoint() {
          throw new Error('unused')
        },
        async readCheckpoint(id) {
          return {
            manifest: {
              id,
              parentId: null,
              createdAt: '2026-01-01T00:00:00.000Z',
              databases: {},
              dirs: {},
              hasBrowserState: false,
            },
          }
        },
        async fork(id) {
          branchSeq += 1
          const port = 4500 + branchSeq
          return {
            id: `b-${branchSeq}`,
            parentCheckpointId: id,
            ports: { portal: port },
            origins: { portal: `http://localhost:${port}` },
            databases: {},
            dirs: {},
            handles: { id: branchSeq },
            addCleanup() {},
            addBeforeCheckpoint() {},
          } satisfies RunningBranch<{ readonly id: number }>
        },
        async saveCheckpoint() {
          throw new Error('unused')
        },
        async teardownBranch(branch) {
          tornDownBranches.push(branch.id)
        },
        async pruneSupersededCheckpoints() {
          throw new Error('unused')
        },
        async close() {
          forkManagerCloseCount += 1
        },
      }
    }

    const browserAdapter: ReplayBrowserAdapter = {
      async launchSession(opts): Promise<LiveBrowserHandle> {
        const listeners = new Set<() => void>()
        userClosers.push(() => {
          for (const l of [...listeners]) l()
        })
        return {
          context: {} as BrowserContext,
          page: { url: () => opts.origins.portal ?? 'about:blank' } as Page,
          currentUrl: opts.origins.portal ?? 'about:blank',
          async attachVirtualAuthenticator() {
            throw new Error('unused')
          },
          async setStepHud() {},
          onUserClose(listener) {
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
          async close() {},
        }
      },
    }

    const manager = await createLiveSessionManager({
      stack: dummyStack,
      stateDir,
      createForkManager,
      browserAdapter,
    })

    expect(createdOptions).toHaveLength(1)
    expect(createdOptions[0]?.leaseKind).toBe('session')
    expect(createdOptions[0]?.sweepOnStart).toBe(true)
    expect(createdOptions[0]?.installSignalHandlers).toBe(false)

    const snapshotsHistory: LiveSessionSnapshot[][] = []
    manager.onChange((list) => snapshotsHistory.push(list))

    const s1 = await manager.openJumpSession({ checkpointId: 'cp-1' })
    const tree = defineFlowTree({
      stack: dummyStack,
      flows: [
        {
          id: 'node-a',
          steps: [
            { name: 's1', run() {} },
            { name: 's2', run() {} },
          ],
        },
      ],
    })
    const s2 = await manager.openStepReplaySession({
      tree,
      nodeId: 'node-a',
      checkpointId: 'cp-root',
      slowMoMs: 0,
      manual: true,
    })

    expect(createdOptions).toHaveLength(1)
    expect(manager.listSessions()).toHaveLength(2)
    expect(manager.getSession(s1.sessionId)).toBe(s1)
    expect(s2.getState().status).toBe('paused')
    expect(manager.nextStep(s2.sessionId)).toBe(true)
    await expect.poll(() => s2.getState().status).toBe('paused')
    expect(s2.getState().nextStep).toBe('s2')
    expect(manager.playRest(s2.sessionId)).toBe(true)

    // Closing session 1 via user window close tears down its branch without closing ForkManager.
    userClosers[0]?.()
    await s1.waitUntilClosed()
    expect(tornDownBranches).toEqual(['b-1'])
    expect(forkManagerCloseCount).toBe(0)
    expect(manager.listSessions().map((s) => s.sessionId)).toEqual([
      s2.sessionId,
    ])

    await s2.waitUntilReady()
    await manager.close()
    await manager.close()
    expect(tornDownBranches).toEqual(['b-1', 'b-2'])
    expect(forkManagerCloseCount).toBe(1)
    expect(manager.listSessions()).toEqual([])
    expect(snapshotsHistory.at(-1)).toEqual([])

    await expect(
      manager.openJumpSession({ checkpointId: 'cp-2' }),
    ).rejects.toThrow(/closed/)
  })

  it('aborts in-flight openJumpSession and openStepReplaySession if close() is called mid-launch', async () => {
    const stateDir = makeTempDir()
    const events: string[] = []
    let branchSeq = 0
    let forkEnteredResolve!: () => void
    const forkEntered = new Promise<void>((res) => {
      forkEnteredResolve = res
    })
    let releaseForkResolve!: () => void
    const releaseFork = new Promise<void>((res) => {
      releaseForkResolve = res
    })

    const createForkManager = async (): Promise<
      ForkManager<{ readonly id: number }>
    > => ({
      leaseId: 'session-race',
      async initRootCheckpoint() {
        throw new Error('unused')
      },
      async readCheckpoint(id) {
        return {
          manifest: {
            id,
            parentId: null,
            createdAt: '2026-01-01T00:00:00.000Z',
            databases: {},
            dirs: {},
            hasBrowserState: false,
          },
        }
      },
      async fork(id) {
        events.push(`fork.start:${id}`)
        forkEnteredResolve()
        await releaseFork
        branchSeq += 1
        const port = 4600 + branchSeq
        events.push(`fork.done:b-${branchSeq}`)
        return {
          id: `b-${branchSeq}`,
          parentCheckpointId: id,
          ports: { portal: port },
          origins: { portal: `http://localhost:${port}` },
          databases: {},
          dirs: {},
          handles: { id: branchSeq },
          addCleanup() {},
          addBeforeCheckpoint() {},
        }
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
    })

    const browserAdapter: ReplayBrowserAdapter = {
      async launchSession(opts): Promise<LiveBrowserHandle> {
        events.push('browser.launch')
        const listeners = new Set<() => void>()
        return {
          context: {} as BrowserContext,
          page: { url: () => opts.origins.portal ?? 'about:blank' } as Page,
          currentUrl: opts.origins.portal ?? 'about:blank',
          async attachVirtualAuthenticator() {
            throw new Error('unused')
          },
          async setStepHud() {},
          onUserClose(listener) {
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
          async close() {
            events.push('browser.close')
          },
        }
      },
    }

    const manager = await createLiveSessionManager({
      stack: dummyStack,
      stateDir,
      createForkManager,
      browserAdapter,
    })

    const openJumpPromise = manager.openJumpSession({ checkpointId: 'cp-race' })
    await forkEntered

    const closePromise = manager.close()
    releaseForkResolve()

    await expect(openJumpPromise).rejects.toThrow(/closed/)
    await closePromise

    expect(manager.listSessions()).toEqual([])
    expect(events).toContain('teardownBranch:b-1')
    expect(events.indexOf('teardownBranch:b-1')).toBeLessThan(
      events.indexOf('forkManager.close'),
    )

    // Also verify concurrent openStepReplaySession is aborted cleanly when close() wins.
    let stepForkEnteredResolve!: () => void
    const stepForkEntered = new Promise<void>((res) => {
      stepForkEnteredResolve = res
    })
    let releaseStepForkResolve!: () => void
    const releaseStepFork = new Promise<void>((res) => {
      releaseStepForkResolve = res
    })
    const stepEvents: string[] = []
    let stepExecuted = false

    const manager2 = await createLiveSessionManager({
      stack: dummyStack,
      stateDir,
      createForkManager: async () => ({
        leaseId: 'session-race-step',
        async initRootCheckpoint() {
          throw new Error('unused')
        },
        async readCheckpoint(id) {
          return {
            manifest: {
              id,
              parentId: null,
              createdAt: '2026-01-01T00:00:00.000Z',
              databases: {},
              dirs: {},
              hasBrowserState: false,
            },
          }
        },
        async fork(id) {
          stepForkEnteredResolve()
          await releaseStepFork
          return {
            id: 'b-step',
            parentCheckpointId: id,
            ports: { portal: 4701 },
            origins: { portal: 'http://localhost:4701' },
            databases: {},
            dirs: {},
            handles: { id: 1 },
            addCleanup() {},
            addBeforeCheckpoint() {},
          }
        },
        async saveCheckpoint() {
          throw new Error('unused')
        },
        async teardownBranch(branch) {
          stepEvents.push(`teardownBranch:${branch.id}`)
        },
        async pruneSupersededCheckpoints() {
          throw new Error('unused')
        },
        async close() {
          stepEvents.push('forkManager.close')
        },
      }),
      browserAdapter,
    })

    const tree = defineFlowTree({
      stack: dummyStack,
      flows: [
        {
          id: 'node-a',
          steps: [
            {
              name: 's1',
              run() {
                stepExecuted = true
              },
            },
          ],
        },
      ],
    })

    const openStepPromise = manager2.openStepReplaySession({
      tree,
      nodeId: 'node-a',
      checkpointId: 'cp-root',
      slowMoMs: 0,
    })
    await stepForkEntered
    const closePromise2 = manager2.close()
    releaseStepForkResolve()

    await expect(openStepPromise).rejects.toThrow(/closed/)
    await closePromise2

    expect(manager2.listSessions()).toEqual([])
    expect(stepExecuted).toBe(false)
    expect(stepEvents).toEqual(['teardownBranch:b-step', 'forkManager.close'])
  })
})
