import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserStateSnapshot } from '#/fork/types'
import {
  defineFlowTree,
  resolveHeadlessOption,
  resolveInitialNavigationUrl,
  resolveJumpTarget,
  resolveStepReplayTarget,
} from '#/index'
import { writeLatestRunPointer, writeRunManifest } from '#/runner/artifacts'
import type { RunManifest } from '#/runner/types'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lumaflow-replay-resolve-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function buildManifest(overrides?: Partial<RunManifest>): RunManifest {
  return {
    runId: 'run-1',
    rootCheckpointId: 'run-1--root',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:02.000Z',
    status: 'failed',
    nodeOrder: ['setup', 'pass-child', 'fail-child', 'skipped-leaf'],
    nodes: {
      setup: {
        id: 'setup',
        parentId: null,
        parentCheckpointId: 'run-1--root',
        checkpointId: 'run-1--node--setup',
        status: 'passed',
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:00:01.000Z',
        durationMs: 1000,
        steps: [{ name: 'seed', status: 'passed', durationMs: 1000 }],
        captures: [],
        artifacts: {},
      },
      'pass-child': {
        id: 'pass-child',
        parentId: 'setup',
        parentCheckpointId: 'run-1--node--setup',
        checkpointId: 'run-1--node--pass-child',
        status: 'passed',
        startedAt: '2026-01-01T00:00:01.000Z',
        finishedAt: '2026-01-01T00:00:02.000Z',
        durationMs: 1000,
        steps: [{ name: 'verify', status: 'passed', durationMs: 1000 }],
        captures: [],
        artifacts: {},
      },
      'fail-child': {
        id: 'fail-child',
        parentId: 'setup',
        parentCheckpointId: 'run-1--node--setup',
        checkpointId: null,
        status: 'failed',
        startedAt: '2026-01-01T00:00:01.000Z',
        finishedAt: '2026-01-01T00:00:02.000Z',
        durationMs: 500,
        error: 'boom',
        steps: [{ name: 'click', status: 'failed', durationMs: 500, error: 'boom' }],
        captures: [],
        artifacts: {},
      },
      'skipped-leaf': {
        id: 'skipped-leaf',
        parentId: 'fail-child',
        parentCheckpointId: null,
        checkpointId: null,
        status: 'skipped',
        startedAt: null,
        finishedAt: null,
        durationMs: 0,
        steps: [{ name: 'never', status: 'skipped', durationMs: 0 }],
        captures: [],
        artifacts: {},
      },
    },
    ...overrides,
  }
}

describe('replay target and URL resolution', () => {
  it('resolves instant jump targets from explicit checkpointId, latest.json, and explicit runId', async () => {
    const stateDir = makeTempDir()
    const latestManifest = buildManifest()
    await writeRunManifest(stateDir, latestManifest)
    await writeLatestRunPointer(stateDir, latestManifest)

    const olderManifest = buildManifest({
      runId: 'run-0',
      rootCheckpointId: 'run-0--root',
      nodes: {
        setup: {
          ...latestManifest.nodes.setup!,
          parentCheckpointId: 'run-0--root',
          checkpointId: 'run-0--node--setup',
        },
      },
    })
    await writeRunManifest(stateDir, olderManifest)

    await expect(
      resolveJumpTarget({ stateDir, checkpointId: 'custom-cp-1' }),
    ).resolves.toEqual({ checkpointId: 'custom-cp-1' })

    await expect(
      resolveJumpTarget({ stateDir, nodeId: 'pass-child' }),
    ).resolves.toEqual({
      checkpointId: 'run-1--node--pass-child',
      nodeId: 'pass-child',
    })

    await expect(
      resolveJumpTarget({ stateDir, nodeId: 'setup', runId: 'run-0' }),
    ).resolves.toEqual({
      checkpointId: 'run-0--node--setup',
      nodeId: 'setup',
    })
  })

  it('rejects instant jump when target is missing, failed, or skipped', async () => {
    const stateDir = makeTempDir()
    const manifest = buildManifest()
    await writeRunManifest(stateDir, manifest)
    await writeLatestRunPointer(stateDir, manifest)

    await expect(resolveJumpTarget({ stateDir })).rejects.toThrow(
      /either checkpointId or nodeId/,
    )
    await expect(
      resolveJumpTarget({ stateDir, nodeId: 'unknown-node' }),
    ).rejects.toThrow(/not found/)
    await expect(
      resolveJumpTarget({ stateDir, nodeId: 'fail-child' }),
    ).rejects.toThrow(/has no saved checkpoint/)
    await expect(
      resolveJumpTarget({ stateDir, nodeId: 'skipped-leaf' }),
    ).rejects.toThrow(/has no saved checkpoint/)
  })

  it('resolves step replay parent checkpoints for passed, failed, and filtered-omitted nodes', async () => {
    const stateDir = makeTempDir()
    const manifest = buildManifest()
    await writeRunManifest(stateDir, manifest)
    await writeLatestRunPointer(stateDir, manifest)

    const tree = defineFlowTree({
      flows: [
        { id: 'setup', steps: [{ name: 'seed', run() {} }] },
        { id: 'pass-child', parent: 'setup', steps: [{ name: 'verify', run() {} }] },
        { id: 'fail-child', parent: 'setup', steps: [{ name: 'click', run() {} }] },
        { id: 'skipped-leaf', parent: 'fail-child', steps: [{ name: 'never', run() {} }] },
        { id: 'unrun-child', parent: 'setup', steps: [{ name: 'later', run() {} }] },
        { id: 'unrun-root', steps: [{ name: 'fresh', run() {} }] },
      ],
    })

    const failedTarget = await resolveStepReplayTarget({
      stateDir,
      tree,
      nodeId: 'fail-child',
    })
    expect(failedTarget.parentCheckpointId).toBe('run-1--node--setup')

    const explicitParent = await resolveStepReplayTarget({
      stateDir,
      tree,
      nodeId: 'pass-child',
      checkpointId: 'override-parent-cp',
    })
    expect(explicitParent.parentCheckpointId).toBe('override-parent-cp')

    // Nodes omitted from a filtered run fall back to their parent checkpoint or root checkpoint.
    const omittedChild = await resolveStepReplayTarget({
      stateDir,
      tree,
      nodeId: 'unrun-child',
    })
    expect(omittedChild.parentCheckpointId).toBe('run-1--node--setup')

    const omittedRoot = await resolveStepReplayTarget({
      stateDir,
      tree,
      nodeId: 'unrun-root',
    })
    expect(omittedRoot.parentCheckpointId).toBe('run-1--root')

    await expect(
      resolveStepReplayTarget({ stateDir, tree, nodeId: 'skipped-leaf' }),
    ).rejects.toThrow(/no available parent checkpoint/)

    await expect(
      resolveStepReplayTarget({ stateDir, tree, nodeId: 'missing-node' }),
    ).rejects.toThrow(/not found in flow tree/)
  })

  it('hydrates checkpoint URLs, falls back to origins.portal for empty or about:blank, and rejects unresolved tokens', () => {
    const origins = {
      portal: 'http://localhost:4101',
      api: 'http://localhost:4102',
    }

    expect(resolveInitialNavigationUrl(undefined, origins)).toBe(
      'http://localhost:4101',
    )
    expect(resolveInitialNavigationUrl(undefined, { api: origins.api })).toBeUndefined()

    const makeSnapshot = (currentUrl: string): BrowserStateSnapshot => ({
      currentUrl,
      storageState: { cookies: [], origins: [] },
      sessionStorage: {},
    })

    expect(
      resolveInitialNavigationUrl(
        makeSnapshot('{{origin:portal}}/account'),
        origins,
      ),
    ).toBe('http://localhost:4101/account')

    expect(resolveInitialNavigationUrl(makeSnapshot(''), origins)).toBe(
      'http://localhost:4101',
    )
    expect(resolveInitialNavigationUrl(makeSnapshot('about:blank'), origins)).toBe(
      'http://localhost:4101',
    )

    expect(() =>
      resolveInitialNavigationUrl(
        makeSnapshot('{{origin:missing}}/login'),
        origins,
      ),
    ).toThrow(/unresolved origin token/)
  })

  it('defaults headless to false and respects LUMAFLOW_HEADLESS or explicit override', () => {
    const prev = process.env.LUMAFLOW_HEADLESS
    try {
      delete process.env.LUMAFLOW_HEADLESS
      expect(resolveHeadlessOption()).toBe(false)
      expect(resolveHeadlessOption(true)).toBe(true)

      process.env.LUMAFLOW_HEADLESS = '1'
      expect(resolveHeadlessOption()).toBe(true)
      expect(resolveHeadlessOption(false)).toBe(false)

      process.env.LUMAFLOW_HEADLESS = 'true'
      expect(resolveHeadlessOption()).toBe(true)
    } finally {
      if (prev === undefined) delete process.env.LUMAFLOW_HEADLESS
      else process.env.LUMAFLOW_HEADLESS = prev
    }
  })
})
