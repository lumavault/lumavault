import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  defineFlowTree,
  listRuns,
  readLatestRunView,
  readNodeA11ySnapshot,
  readRunView,
  type RunManifest,
  type StackDefinition,
} from '#/index'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lumaflow-viewer-runs-'))
  tempDirs.push(dir)
  return dir
}

function writeJson(filePath: string, data: unknown): void {
  mkdirSync(join(filePath, '..'), { recursive: true })
  writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8')
}

function writeFakeCheckpoint(stateDir: string, id: string): void {
  writeJson(join(stateDir, 'checkpoints', id, 'manifest.json'), {
    id,
    parentId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    databases: {},
    dirs: {},
    hasBrowserState: false,
  })
}

const dummyStack: StackDefinition = {
  async start() {
    return { services: [], handles: {} }
  },
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('viewer run discovery and node capabilities', () => {
  it('returns empty runs when stateDir has no runs and ignores corrupt manifests', async () => {
    const stateDir = makeTempDir()
    expect(await listRuns(stateDir)).toEqual([])
    expect(await readLatestRunView(stateDir, defineFlowTree({ flows: [] }))).toBeNull()

    mkdirSync(join(stateDir, 'runs', '.tmp-work'), { recursive: true })
    mkdirSync(join(stateDir, 'runs', 'broken-run'), { recursive: true })
    writeFileSync(
      join(stateDir, 'runs', 'broken-run', 'manifest.json'),
      '{not json',
      'utf8',
    )

    expect(await listRuns(stateDir)).toEqual([])
  })

  it('lists runs sorted newest-first and respects latest.json pointer with fallback', async () => {
    const stateDir = makeTempDir()
    const runOld: RunManifest = {
      runId: 'run-old',
      rootCheckpointId: 'run-old--root',
      startedAt: '2026-01-01T10:00:00.000Z',
      finishedAt: '2026-01-01T10:01:00.000Z',
      status: 'passed',
      nodeOrder: ['root'],
      nodes: {
        root: {
          id: 'root',
          parentId: null,
          parentCheckpointId: 'run-old--root',
          checkpointId: 'run-old--node--root',
          status: 'passed',
          startedAt: '2026-01-01T10:00:00.000Z',
          finishedAt: '2026-01-01T10:01:00.000Z',
          durationMs: 100,
          steps: [{ name: 's1', status: 'passed', durationMs: 100 }],
          captures: [],
          artifacts: {},
        },
      },
    }
    const runNew: RunManifest = {
      ...runOld,
      runId: 'run-new',
      rootCheckpointId: 'run-new--root',
      startedAt: '2026-01-02T10:00:00.000Z',
      finishedAt: '2026-01-02T10:01:00.000Z',
      status: 'failed',
    }
    writeJson(join(stateDir, 'runs', 'run-old', 'manifest.json'), runOld)
    writeJson(join(stateDir, 'runs', 'run-new', 'manifest.json'), runNew)
    writeJson(join(stateDir, 'runs', 'latest.json'), {
      runId: 'run-old',
      status: 'passed',
      finishedAt: runOld.finishedAt,
      manifestPath: 'run-old/manifest.json',
    })

    const listed = await listRuns(stateDir)
    expect(listed.map((r) => [r.runId, r.isLatest])).toEqual([
      ['run-new', false],
      ['run-old', true],
    ])

    const tree = defineFlowTree({
      stack: dummyStack,
      flows: [{ id: 'root', steps: [{ name: 's1', run() {} }] }],
    })
    const latestView = await readLatestRunView(stateDir, tree)
    expect(latestView?.runId).toBe('run-old')

    writeJson(join(stateDir, 'runs', 'latest.json'), {
      runId: 'deleted-run',
      status: 'passed',
      finishedAt: runOld.finishedAt,
      manifestPath: 'deleted-run/manifest.json',
    })
    const fallbackView = await readLatestRunView(stateDir, tree)
    expect(fallbackView?.runId).toBe('run-new')
  })

  it('computes tree hierarchy, effective parent checkpoints, disk pruning, and capabilities accurately', async () => {
    const stateDir = makeTempDir()
    const runId = 'run-cap-1'

    writeFakeCheckpoint(stateDir, `${runId}--root`)
    writeFakeCheckpoint(stateDir, `${runId}--node--root`)
    // Intentionally omit child-pass checkpoint from disk to simulate pruning.

    const manifest: RunManifest = {
      runId,
      rootCheckpointId: `${runId}--root`,
      startedAt: '2026-01-03T00:00:00.000Z',
      finishedAt: '2026-01-03T00:01:00.000Z',
      status: 'failed',
      nodeOrder: [
        'root',
        'child-pass',
        'child-fail',
        'skipped-grandchild',
        'zero-steps',
        'removed-node',
      ],
      nodes: {
        root: {
          id: 'root',
          title: 'Root Node',
          parentId: null,
          parentCheckpointId: `${runId}--root`,
          checkpointId: `${runId}--node--root`,
          status: 'passed',
          startedAt: '2026-01-03T00:00:00.000Z',
          finishedAt: '2026-01-03T00:00:10.000Z',
          durationMs: 100,
          steps: [{ name: 'boot', status: 'passed', durationMs: 100 }],
          captures: [
            {
              label: 'Mid Shot',
              slug: '01-mid-shot',
              capturedAt: '2026-01-03T00:00:05.000Z',
              url: 'http://localhost:3000/mid',
              viewportScreenshot: 'nodes/root/captures/01-mid-shot/viewport.png',
              fullPageScreenshot: 'nodes/root/captures/01-mid-shot/full-page.png',
              a11ySnapshot: 'nodes/root/captures/01-mid-shot/a11y.json',
            },
          ],
          artifacts: {
            viewportScreenshot: 'nodes/root/viewport.png',
            a11ySnapshot: 'nodes/root/a11y.json',
            trace: 'nodes/root/trace.zip',
          },
        },
        'child-pass': {
          id: 'child-pass',
          parentId: 'root',
          parentCheckpointId: `${runId}--node--root`,
          checkpointId: `${runId}--node--child-pass`,
          status: 'passed',
          startedAt: '2026-01-03T00:00:10.000Z',
          finishedAt: '2026-01-03T00:00:20.000Z',
          durationMs: 200,
          steps: [{ name: 'check', status: 'passed', durationMs: 200 }],
          captures: [],
          artifacts: {},
        },
        'child-fail': {
          id: 'child-fail',
          parentId: 'root',
          parentCheckpointId: `${runId}--node--root`,
          checkpointId: null,
          status: 'failed',
          startedAt: '2026-01-03T00:00:20.000Z',
          finishedAt: '2026-01-03T00:00:30.000Z',
          durationMs: 300,
          error: 'boom',
          steps: [{ name: 'fail', status: 'failed', durationMs: 300, error: 'boom' }],
          captures: [],
          artifacts: {},
        },
        'skipped-grandchild': {
          id: 'skipped-grandchild',
          parentId: 'child-fail',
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
        'zero-steps': {
          id: 'zero-steps',
          parentId: 'root',
          parentCheckpointId: `${runId}--node--root`,
          checkpointId: `${runId}--node--zero-steps`,
          status: 'passed',
          startedAt: '2026-01-03T00:00:30.000Z',
          finishedAt: '2026-01-03T00:00:31.000Z',
          durationMs: 10,
          steps: [],
          captures: [],
          artifacts: {},
        },
        'removed-node': {
          id: 'removed-node',
          parentId: 'root',
          parentCheckpointId: `${runId}--node--root`,
          checkpointId: null,
          status: 'failed',
          startedAt: '2026-01-03T00:00:31.000Z',
          finishedAt: '2026-01-03T00:00:32.000Z',
          durationMs: 10,
          steps: [{ name: 'old', status: 'failed', durationMs: 10 }],
          captures: [],
          artifacts: {},
        },
      },
    }
    writeJson(join(stateDir, 'runs', runId, 'manifest.json'), manifest)
    writeJson(join(stateDir, 'runs', runId, 'nodes', 'root', 'a11y.json'), {
      role: 'main',
    })
    writeJson(
      join(
        stateDir,
        'runs',
        runId,
        'nodes',
        'root',
        'captures',
        '01-mid-shot',
        'a11y.json',
      ),
      { role: 'dialog' },
    )

    const tree = defineFlowTree({
      stack: dummyStack,
      flows: [
        { id: 'root', steps: [{ name: 'boot', run() {} }] },
        {
          id: 'child-pass',
          parent: 'root',
          steps: [{ name: 'check', run() {} }],
        },
        {
          id: 'child-fail',
          parent: 'root',
          steps: [{ name: 'fail', run() {} }],
        },
        {
          id: 'skipped-grandchild',
          parent: 'child-fail',
          steps: [{ name: 'never', run() {} }],
        },
        { id: 'zero-steps', parent: 'root', steps: [] },
      ],
    })

    const view = await readRunView(stateDir, runId, tree)
    expect(view).not.toBeNull()
    expect(view!.rootIds).toEqual(['root'])
    expect(view!.nodes.root!.depth).toBe(0)
    expect(view!.nodes['skipped-grandchild']!.depth).toBe(2)

    expect(view!.nodes.root!.capabilities).toEqual({
      canOpenLive: true,
      canReplayFromParent: true,
      canShowTrace: true,
    })

    expect(view!.nodes['child-pass']!.capabilities).toMatchObject({
      canOpenLive: false,
      canReplayFromParent: true,
      canShowTrace: false,
    })
    expect(view!.nodes['child-pass']!.capabilities.openLiveDisabledReason).toMatch(
      /no longer on disk/,
    )

    expect(view!.nodes['child-fail']!.capabilities).toMatchObject({
      canOpenLive: false,
      canReplayFromParent: true,
    })

    expect(view!.nodes['skipped-grandchild']!.capabilities).toMatchObject({
      canOpenLive: false,
      canReplayFromParent: false,
    })
    expect(
      view!.nodes['skipped-grandchild']!.capabilities.replayFromParentDisabledReason,
    ).toMatch(/did not produce a checkpoint/)

    expect(view!.nodes['zero-steps']!.capabilities.canReplayFromParent).toBe(
      false,
    )
    expect(
      view!.nodes['zero-steps']!.capabilities.replayFromParentDisabledReason,
    ).toMatch(/no steps/)

    expect(view!.nodes['removed-node']!.capabilities.canReplayFromParent).toBe(
      false,
    )
    expect(
      view!.nodes['removed-node']!.capabilities.replayFromParentDisabledReason,
    ).toMatch(/not defined in the current flow tree/)

    // Stack-less flow tree disables live actions cleanly.
    const readOnlyView = await readRunView(
      stateDir,
      runId,
      defineFlowTree({ flows: tree.flows }),
    )
    expect(readOnlyView!.hasStack).toBe(false)
    expect(readOnlyView!.nodes.root!.capabilities.canOpenLive).toBe(false)
    expect(readOnlyView!.nodes.root!.capabilities.canReplayFromParent).toBe(
      false,
    )
    expect(readOnlyView!.nodes.root!.capabilities.canShowTrace).toBe(true)

    expect(await readNodeA11ySnapshot(stateDir, runId, 'root')).toEqual({
      role: 'main',
    })
    expect(
      await readNodeA11ySnapshot(stateDir, runId, 'root', '01-mid-shot'),
    ).toEqual({ role: 'dialog' })
    expect(
      await readNodeA11ySnapshot(stateDir, runId, 'root', 'missing-slug'),
    ).toBeNull()
  })
})
