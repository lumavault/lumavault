import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  parseReplayArgs,
  runCli,
  type LiveSession,
  type LiveSessionSnapshot,
  type OpenLiveSessionOptions,
  type ReplayNodeFromParentOptions,
} from '#/index'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lumaflow-replay-cli-'))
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

class FakeStdin extends EventEmitter {
  readable = true
  paused = false
  resumed = false
  resume() {
    this.resumed = true
    return this
  }
  pause() {
    this.paused = true
    return this
  }
}

function createFakeSession(
  mode: 'jump' | 'step',
  onStop?: () => void,
  initialStatus?: 'stepping' | 'paused' | 'ready',
): {
  session: LiveSession
  finish: (finalStatus?: 'stopped' | 'error') => void
  pauseCalls: () => number
  nextStepCalls: () => number
  playRestCalls: () => number
  takeOverCalls: () => number
  stopCalls: () => number
} {
  let pauseCount = 0
  let nextStepCount = 0
  let playRestCount = 0
  let takeOverCount = 0
  let stopCount = 0
  let resolveClosed!: (s: LiveSessionSnapshot) => void
  const closedPromise = new Promise<LiveSessionSnapshot>((res) => {
    resolveClosed = res
  })

  const resolvedStatus =
    initialStatus ?? (mode === 'step' ? 'stepping' : 'ready')
  let state: LiveSessionSnapshot = {
    sessionId: 'live-test-1',
    mode,
    status: resolvedStatus,
    checkpointId: 'cp-1',
    currentStep: resolvedStatus === 'stepping' ? 'step-1' : null,
    nextStep: resolvedStatus === 'paused' ? 'step-1' : null,
    pausePending: false,
    completedSteps: [],
    totalSteps: mode === 'step' ? 2 : 0,
    origins: { portal: 'http://localhost:4301' },
    portalUrl: 'http://localhost:4301',
    currentUrl: 'http://localhost:4301',
    startedAt: '2026-01-01T00:00:00.000Z',
  }

  const finish = (finalStatus: 'stopped' | 'error' = 'stopped') => {
    state = { ...state, status: finalStatus }
    resolveClosed(state)
  }

  const session: LiveSession = {
    sessionId: state.sessionId,
    mode,
    branch: {
      id: 'b-1',
      parentCheckpointId: 'cp-1',
      ports: { portal: 4301 },
      origins: state.origins,
      databases: {},
      dirs: {},
      handles: {},
      addCleanup() {},
      addBeforeCheckpoint() {},
    },
    portalUrl: state.portalUrl,
    getState: () => state,
    onStateChange: () => () => {},
    pause() {
      pauseCount += 1
      return mode === 'step'
    },
    nextStep() {
      nextStepCount += 1
      return mode === 'step'
    },
    playRest() {
      playRestCount += 1
      return mode === 'step'
    },
    takeOver() {
      takeOverCount += 1
      return mode === 'step'
    },
    async stop() {
      stopCount += 1
      onStop?.()
      finish('stopped')
    },
    waitUntilReady: async () => state,
    waitUntilClosed: () => closedPromise,
  }

  return {
    session,
    finish,
    pauseCalls: () => pauseCount,
    nextStepCalls: () => nextStepCount,
    playRestCalls: () => playRestCount,
    takeOverCalls: () => takeOverCount,
    stopCalls: () => stopCount,
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('lumaflow CLI replay subcommand', () => {
  it('parses jump and step replay flags', () => {
    expect(parseReplayArgs(['flows.ts', 'login'])).toEqual({
      entryPath: 'flows.ts',
      target: 'login',
      mode: 'jump',
    })

    expect(
      parseReplayArgs([
        'flows.ts',
        '--checkpoint=run-1--node--login',
        '--state-dir',
        '.custom',
      ]),
    ).toEqual({
      entryPath: 'flows.ts',
      mode: 'jump',
      checkpointId: 'run-1--node--login',
      stateDir: '.custom',
    })

    expect(
      parseReplayArgs([
        'flows.ts',
        'invites',
        '--mode',
        'step',
        '--run=20260101T000000Z-abc123',
        '--slow-mo',
        '0',
        '--manual',
      ]),
    ).toEqual({
      entryPath: 'flows.ts',
      target: 'invites',
      mode: 'step',
      runId: '20260101T000000Z-abc123',
      slowMoMs: 0,
      manual: true,
    })
  })

  it('rejects malformed replay CLI arguments', () => {
    expect(() => parseReplayArgs([])).toThrow(/usage:/)
    expect(() => parseReplayArgs(['flows.ts'])).toThrow(/usage:/)
    expect(() => parseReplayArgs(['flows.ts', '--mode', 'step'])).toThrow(
      /step mode requires/,
    )
    expect(() => parseReplayArgs(['flows.ts', 'a', '--manual'])).toThrow(
      /--manual requires --mode step/,
    )
    expect(() =>
      parseReplayArgs(['flows.ts', 'a', '--mode', 'step', '--manual=1']),
    ).toThrow(/does not take a value/)
    expect(() => parseReplayArgs(['flows.ts', 'a', 'b'])).toThrow(
      /unexpected argument/,
    )
    expect(() => parseReplayArgs(['flows.ts', 'a', '--mode', 'fast'])).toThrow(
      /--mode must be jump or step/,
    )
    expect(() => parseReplayArgs(['flows.ts', 'a', '--slow-mo', '-1'])).toThrow(
      /non-negative integer/,
    )
    expect(() => parseReplayArgs(['flows.ts', 'a', '--unknown'])).toThrow(
      /unknown option/,
    )
  })

  it('dispatches jump and step replay commands and wires stdin takeOver/stop controls', async () => {
    const dir = makeTempDir()
    const entry = join(dir, 'flows.mjs')
    writeFileSync(
      entry,
      'export default { stack: { start: async () => ({ services: [], handles: {} }) }, flows: [{ id: "root", steps: [{ name: "s", run() {} }] }] }\n',
    )

    let jumpOpts: OpenLiveSessionOptions | undefined
    const jumpFake = createFakeSession('jump')
    const jumpIo = captureIo()
    const jumpStdin = new FakeStdin()
    const jumpPromise = runCli(
      ['replay', entry, '--checkpoint', 'cp-1', '--state-dir', 'custom'],
      jumpIo.io,
      dir,
      {
        installSignalHandlers: false,
        stdin: jumpStdin as unknown as NodeJS.ReadableStream,
        openLiveSession: async (opts) => {
          jumpOpts = opts
          return jumpFake.session
        },
      },
    )

    await new Promise((r) => setTimeout(r, 20))
    jumpStdin.emit('data', 'q\n')
    expect(await jumpPromise).toBe(0)
    expect(jumpOpts?.checkpointId).toBe('cp-1')
    expect(jumpOpts?.stateDir).toBe(resolve(dir, 'custom'))
    expect(jumpFake.stopCalls()).toBe(1)
    expect(jumpStdin.paused).toBe(true)

    let stepOpts: ReplayNodeFromParentOptions | undefined
    const stepFake = createFakeSession('step')
    const stepIo = captureIo()
    const stepStdin = new FakeStdin()
    const stepPromise = runCli(
      ['replay', entry, 'root', '--mode', 'step', '--slow-mo', '250'],
      stepIo.io,
      dir,
      {
        installSignalHandlers: false,
        stdin: stepStdin as unknown as NodeJS.ReadableStream,
        replayNodeFromParent: async (opts) => {
          stepOpts = opts
          return stepFake.session
        },
      },
    )

    await new Promise((r) => setTimeout(r, 20))
    stepStdin.emit('data', 'p\n')
    stepStdin.emit('data', 'n\n')
    stepStdin.emit('data', 'r\n')
    stepStdin.emit('data', 't\n')
    stepStdin.emit('data', '\n')
    expect(stepFake.pauseCalls()).toBe(1)
    expect(stepFake.nextStepCalls()).toBe(1)
    expect(stepFake.playRestCalls()).toBe(1)
    expect(stepFake.takeOverCalls()).toBe(2)
    stepFake.finish('error')
    expect(await stepPromise).toBe(1)
    expect(stepOpts?.nodeId).toBe('root')
    expect(stepOpts?.slowMoMs).toBe(250)

    let manualOpts: ReplayNodeFromParentOptions | undefined
    const manualFake = createFakeSession('step', undefined, 'paused')
    const manualIo = captureIo()
    const manualStdin = new FakeStdin()
    const manualPromise = runCli(
      ['replay', entry, 'root', '--mode', 'step', '--manual'],
      manualIo.io,
      dir,
      {
        installSignalHandlers: false,
        stdin: manualStdin as unknown as NodeJS.ReadableStream,
        replayNodeFromParent: async (opts) => {
          manualOpts = opts
          return manualFake.session
        },
      },
    )

    await new Promise((r) => setTimeout(r, 20))
    manualStdin.emit('data', '\n')
    expect(manualFake.nextStepCalls()).toBe(1)
    expect(manualFake.takeOverCalls()).toBe(0)
    manualStdin.emit('data', 'q\n')
    expect(await manualPromise).toBe(0)
    expect(manualOpts?.manual).toBe(true)
  })

  it('exits 1 when the flow tree omits stack', async () => {
    const dir = makeTempDir()
    const entry = join(dir, 'no-stack.mjs')
    writeFileSync(
      entry,
      'export default { flows: [{ id: "root", steps: [] }] }\n',
    )
    const { io, err } = captureIo()
    const code = await runCli(['replay', entry, 'root'], io, dir)
    expect(code).toBe(1)
    expect(err.join('\n')).toMatch(/must define a stack/)
  })
})
