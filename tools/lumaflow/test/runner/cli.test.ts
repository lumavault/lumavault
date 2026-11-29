import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  parseRunArgs,
  runCli,
  type RunFlowTreeOptions,
  type RunFlowTreeResult,
} from '#/index'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lumaflow-cli-runner-'))
  tempDirs.push(dir)
  return dir
}

function captureIo() {
  const out: string[] = []
  const err: string[] = []
  return {
    io: {
      stdout: (line: string) => out.push(line),
      stderr: (line: string) => err.push(line),
    },
    out,
    err,
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('lumaflow CLI run subcommand', () => {
  it('parses entry path, repeated filters, concurrency, and state-dir flags', () => {
    expect(parseRunArgs(['src/index.ts'])).toEqual({
      entryPath: 'src/index.ts',
      filters: [],
    })

    expect(
      parseRunArgs([
        'src/index.ts',
        '--filter',
        'leaf-a',
        '--filter=leaf-b,leaf-c',
        '--concurrency',
        '4',
        '--state-dir=.custom-state',
      ]),
    ).toEqual({
      entryPath: 'src/index.ts',
      filters: ['leaf-a', 'leaf-b', 'leaf-c'],
      concurrency: 4,
      stateDir: '.custom-state',
    })

    expect(parseRunArgs(['--concurrency=2', 'flows.ts'])).toEqual({
      entryPath: 'flows.ts',
      filters: [],
      concurrency: 2,
    })
  })

  it('rejects malformed run CLI arguments', () => {
    expect(() => parseRunArgs([])).toThrow(/usage:/)
    expect(() => parseRunArgs(['a.ts', 'b.ts'])).toThrow(/unexpected argument/)
    expect(() => parseRunArgs(['a.ts', '--bogus'])).toThrow(/unknown option/)
    expect(() => parseRunArgs(['a.ts', '--filter'])).toThrow(/missing value/)
    expect(() => parseRunArgs(['a.ts', '--filter='])).toThrow(/missing value/)
    expect(() => parseRunArgs(['a.ts', '--concurrency', '0'])).toThrow(
      /positive integer/,
    )
    expect(() => parseRunArgs(['a.ts', '--concurrency=abc'])).toThrow(
      /positive integer/,
    )
    expect(() => parseRunArgs(['a.ts', '--state-dir'])).toThrow(/missing value/)
  })

  it('invokes runFlowTree with parsed options and formats pass/fail summaries', async () => {
    const dir = makeTempDir()
    const entry = join(dir, 'flows.mjs')
    writeFileSync(
      entry,
      'export default { flows: [{ id: "root", steps: [{ name: "s", run() {} }] }] }\n',
    )

    let capturedOptions: RunFlowTreeOptions | undefined
    const fakeResult: RunFlowTreeResult = {
      runDir: join(dir, 'custom-state', 'runs', 'r1'),
      manifestPath: join(dir, 'custom-state', 'runs', 'r1', 'manifest.json'),
      manifest: {
        runId: 'r1',
        rootCheckpointId: 'r1--root',
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:00:01.000Z',
        status: 'passed',
        targetFilter: ['root'],
        nodeOrder: ['root'],
        nodes: {
          root: {
            id: 'root',
            parentId: null,
            parentCheckpointId: 'r1--root',
            checkpointId: 'r1--node--root',
            status: 'passed',
            startedAt: '2026-01-01T00:00:00.000Z',
            finishedAt: '2026-01-01T00:00:01.000Z',
            durationMs: 120,
            steps: [{ name: 's', status: 'passed', durationMs: 120 }],
            captures: [],
            artifacts: {},
          },
        },
      },
    }

    const { io, out, err } = captureIo()
    const passCode = await runCli(
      [
        'run',
        entry,
        '--filter',
        'root',
        '--concurrency',
        '2',
        '--state-dir',
        'custom-state',
      ],
      io,
      dir,
      {
        runFlowTree: async (_tree, opts) => {
          capturedOptions = opts
          return fakeResult
        },
      },
    )

    expect(passCode).toBe(0)
    expect(err).toEqual([])
    expect(capturedOptions).toEqual({
      stateDir: resolve(dir, 'custom-state'),
      filter: ['root'],
      concurrency: 2,
    })
    expect(out[0]).toContain('run r1 (passed, 1 passed, 0 failed, 0 skipped)')
    expect(out[1]).toContain('PASS  root (120ms)')
    expect(out[2]).toContain('manifest.json')

    const failedCapture = captureIo()
    const failCode = await runCli(['run', entry], failedCapture.io, dir, {
      runFlowTree: async () => ({
        ...fakeResult,
        manifest: {
          ...fakeResult.manifest,
          status: 'failed',
          nodes: {
            root: {
              ...fakeResult.manifest.nodes.root!,
              status: 'failed',
              checkpointId: null,
              error: 'assertion failed',
            },
          },
        },
      }),
    })

    expect(failCode).toBe(1)
    expect(failedCapture.out[1]).toContain(
      'FAIL  root (120ms) - assertion failed',
    )
  })

  it('exits 1 with a clear error when a non-empty flow tree omits stack', async () => {
    const dir = makeTempDir()
    const entry = join(dir, 'no-stack.mjs')
    writeFileSync(
      entry,
      'export default { flows: [{ id: "root", steps: [{ name: "s", run() {} }] }] }\n',
    )
    const { io, err } = captureIo()
    const code = await runCli(['run', entry], io, dir)

    expect(code).toBe(1)
    expect(err.join('\n')).toMatch(/must define a stack/)
  })
})
