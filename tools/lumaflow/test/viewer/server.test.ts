import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { get as httpGet } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  defineFlowTree,
  startViewerServer,
  type LiveSession,
  type LiveSessionManager,
  type LiveSessionSnapshot,
  type RunManifest,
  type StackDefinition,
} from '#/index'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lumaflow-viewer-srv-'))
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

function createFakeManager(): {
  manager: LiveSessionManager
  emitUserClose: (sessionId: string) => void
  closedCount: () => number
  stepOpenCalls: () => Array<{
    readonly nodeId: string
    readonly slowMoMs?: number
    readonly manual?: boolean
  }>
} {
  const sessions = new Map<
    string,
    {
      snapshot: LiveSessionSnapshot
      update: (patch: Partial<LiveSessionSnapshot>) => void
    }
  >()
  const listeners = new Set<(list: LiveSessionSnapshot[]) => void>()
  const recordedStepOpens: Array<{
    readonly nodeId: string
    readonly slowMoMs?: number
    readonly manual?: boolean
  }> = []
  let seq = 0
  let closeCalls = 0

  const listSnapshots = () =>
    [...sessions.values()].map((item) => item.snapshot)
  const notify = () => {
    const snap = listSnapshots()
    for (const fn of [...listeners]) fn(snap)
  }

  const pauseEntry = (sessionId: string): boolean => {
    const entry = sessions.get(sessionId)
    if (
      !entry ||
      entry.snapshot.mode !== 'step' ||
      entry.snapshot.status !== 'stepping' ||
      entry.snapshot.pausePending
    ) {
      return false
    }
    entry.update({ pausePending: true })
    return true
  }

  const nextStepEntry = (sessionId: string): boolean => {
    const entry = sessions.get(sessionId)
    if (
      !entry ||
      entry.snapshot.mode !== 'step' ||
      entry.snapshot.status !== 'paused'
    ) {
      return false
    }
    entry.update({
      status: 'stepping',
      currentStep: entry.snapshot.nextStep ?? 'step-1',
      nextStep: null,
      pausePending: true,
    })
    return true
  }

  const playRestEntry = (sessionId: string): boolean => {
    const entry = sessions.get(sessionId)
    if (!entry || entry.snapshot.mode !== 'step') {
      return false
    }
    if (entry.snapshot.status === 'paused') {
      entry.update({
        status: 'stepping',
        currentStep: entry.snapshot.nextStep ?? 'step-1',
        nextStep: null,
        pausePending: false,
      })
      return true
    }
    if (entry.snapshot.status === 'stepping' && entry.snapshot.pausePending) {
      entry.update({ pausePending: false })
      return true
    }
    return false
  }

  const takeOverEntry = (sessionId: string): boolean => {
    const entry = sessions.get(sessionId)
    if (
      !entry ||
      entry.snapshot.mode !== 'step' ||
      (entry.snapshot.status !== 'stepping' &&
        entry.snapshot.status !== 'paused')
    ) {
      return false
    }
    entry.update({
      status: 'handed-over',
      currentStep: null,
      nextStep: null,
      pausePending: false,
    })
    return true
  }

  const buildSessionHandle = (sessionId: string): LiveSession => {
    const entry = sessions.get(sessionId)!
    return {
      sessionId,
      ...(entry.snapshot.nodeId ? { nodeId: entry.snapshot.nodeId } : {}),
      mode: entry.snapshot.mode,
      branch: {
        id: `b-${sessionId}`,
        parentCheckpointId: entry.snapshot.checkpointId,
        ports: { portal: 4501 },
        origins: entry.snapshot.origins,
        databases: {},
        dirs: {},
        handles: {},
        addCleanup() {},
        addBeforeCheckpoint() {},
      },
      portalUrl: entry.snapshot.portalUrl,
      getState: () => entry.snapshot,
      onStateChange: () => () => {},
      pause: () => pauseEntry(sessionId),
      nextStep: () => nextStepEntry(sessionId),
      playRest: () => playRestEntry(sessionId),
      takeOver: () => takeOverEntry(sessionId),
      async stop() {
        entry.update({
          status: 'stopped',
          currentStep: null,
          nextStep: null,
          pausePending: false,
          stoppedAt: '2026-01-01T00:05:00.000Z',
        })
      },
      waitUntilReady: async () => entry.snapshot,
      waitUntilClosed: async () => entry.snapshot,
    }
  }

  const makeSession = (initial: LiveSessionSnapshot): LiveSession => {
    const entry = {
      snapshot: initial,
      update(patch: Partial<LiveSessionSnapshot>) {
        entry.snapshot = { ...entry.snapshot, ...patch }
        if (entry.snapshot.status === 'stopped') {
          sessions.delete(initial.sessionId)
        }
        notify()
      },
    }
    sessions.set(initial.sessionId, entry)
    notify()
    return buildSessionHandle(initial.sessionId)
  }

  const manager: LiveSessionManager = {
    async openJumpSession(params) {
      const id = `live-${++seq}`
      return makeSession({
        sessionId: id,
        ...(params.nodeId ? { nodeId: params.nodeId } : {}),
        mode: 'jump',
        status: 'ready',
        checkpointId: params.checkpointId ?? 'run-1--node--root',
        currentStep: null,
        nextStep: null,
        pausePending: false,
        completedSteps: [],
        totalSteps: 0,
        origins: { portal: 'http://localhost:4501' },
        portalUrl: 'http://localhost:4501',
        currentUrl: 'http://localhost:4501/home',
        startedAt: '2026-01-01T00:00:00.000Z',
      })
    },
    async openStepReplaySession(params) {
      recordedStepOpens.push({
        nodeId: params.nodeId,
        ...(params.slowMoMs !== undefined ? { slowMoMs: params.slowMoMs } : {}),
        ...(params.manual !== undefined ? { manual: params.manual } : {}),
      })
      const id = `live-${++seq}`
      const isManual = params.manual === true
      return makeSession({
        sessionId: id,
        nodeId: params.nodeId,
        mode: 'step',
        status: isManual ? 'paused' : 'stepping',
        checkpointId: params.checkpointId ?? 'run-1--node--root',
        parentCheckpointId: params.checkpointId ?? 'run-1--node--root',
        currentStep: isManual ? null : 'step-1',
        nextStep: isManual ? 'step-1' : null,
        pausePending: false,
        completedSteps: [],
        totalSteps: 2,
        origins: { portal: 'http://localhost:4502' },
        portalUrl: 'http://localhost:4502',
        currentUrl: 'http://localhost:4502/home',
        startedAt: '2026-01-01T00:00:00.000Z',
      })
    },
    listSessions: listSnapshots,
    getSession(sessionId) {
      if (!sessions.has(sessionId)) return undefined
      return buildSessionHandle(sessionId)
    },
    pause: pauseEntry,
    nextStep: nextStepEntry,
    playRest: playRestEntry,
    takeOver: takeOverEntry,
    async stop(sessionId) {
      const entry = sessions.get(sessionId)
      if (!entry) return
      entry.update({
        status: 'stopped',
        currentStep: null,
        nextStep: null,
        pausePending: false,
        stoppedAt: '2026-01-01T00:05:00.000Z',
      })
    },
    async stopAll() {
      for (const id of [...sessions.keys()]) {
        await manager.stop(id)
      }
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async close() {
      closeCalls += 1
      await manager.stopAll()
      listeners.clear()
    },
  }

  return {
    manager,
    emitUserClose(sessionId) {
      const entry = sessions.get(sessionId)
      if (!entry) return
      entry.update({
        status: 'stopped',
        currentStep: null,
        nextStep: null,
        pausePending: false,
        stoppedAt: '2026-01-01T00:06:00.000Z',
      })
    },
    closedCount: () => closeCalls,
    stepOpenCalls: () => [...recordedStepOpens],
  }
}

function rawGetStatus(baseUrl: string, rawPath: string): Promise<number> {
  const parsed = new URL(baseUrl)
  return new Promise((resolve, reject) => {
    const req = httpGet(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: rawPath,
      },
      (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      },
    )
    req.on('error', reject)
  })
}

async function openSseStream(url: string): Promise<{
  events: LiveSessionSnapshot[][]
  waitForCount: (count: number) => Promise<LiveSessionSnapshot[][]>
  close: () => void
}> {
  const events: LiveSessionSnapshot[][] = []
  const waiters: Array<() => void> = []

  const req = httpGet(url, (res) => {
    res.setEncoding('utf8')
    let buffer = ''
    res.on('data', (chunk: string) => {
      buffer += chunk
      let sepIndex = buffer.indexOf('\n\n')
      while (sepIndex !== -1) {
        const frame = buffer.slice(0, sepIndex)
        buffer = buffer.slice(sepIndex + 2)
        const dataLine = frame
          .split('\n')
          .find((line) => line.startsWith('data: '))
        if (dataLine) {
          events.push(
            JSON.parse(
              dataLine.slice('data: '.length),
            ) as LiveSessionSnapshot[],
          )
          while (waiters.length > 0) {
            waiters.shift()?.()
          }
        }
        sepIndex = buffer.indexOf('\n\n')
      }
    })
  })

  return {
    events,
    async waitForCount(count: number) {
      const deadline = Date.now() + 2_000
      while (events.length < count) {
        if (Date.now() > deadline) {
          throw new Error(
            `timed out waiting for ${count} SSE events, got ${events.length}`,
          )
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 25)
          waiters.push(() => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
      return events
    },
    close() {
      req.destroy()
    },
  }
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

describe('viewer HTTP server, API routes, SSE stream, and security', () => {
  it('serves static assets, run artifacts, trace launcher, live session controls, and SSE events', async () => {
    const stateDir = makeTempDir()
    const runId = 'run-1'
    writeFakeCheckpoint(stateDir, `${runId}--root`)
    writeFakeCheckpoint(stateDir, `${runId}--node--root`)

    const manifest: RunManifest = {
      runId,
      rootCheckpointId: `${runId}--root`,
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:00:10.000Z',
      status: 'passed',
      nodeOrder: ['root', 'child', 'empty'],
      nodes: {
        root: {
          id: 'root',
          parentId: null,
          parentCheckpointId: `${runId}--root`,
          checkpointId: `${runId}--node--root`,
          status: 'passed',
          startedAt: '2026-01-01T00:00:00.000Z',
          finishedAt: '2026-01-01T00:00:05.000Z',
          durationMs: 50,
          steps: [{ name: 'boot', status: 'passed', durationMs: 50 }],
          captures: [],
          artifacts: {
            viewportScreenshot: 'nodes/root/viewport.png',
            a11ySnapshot: 'nodes/root/a11y.json',
            trace: 'nodes/root/trace.zip',
          },
        },
        child: {
          id: 'child',
          parentId: 'root',
          parentCheckpointId: `${runId}--node--root`,
          checkpointId: null,
          status: 'failed',
          startedAt: '2026-01-01T00:00:05.000Z',
          finishedAt: '2026-01-01T00:00:10.000Z',
          durationMs: 50,
          error: 'child error',
          steps: [
            { name: 'step-1', status: 'passed', durationMs: 25 },
            { name: 'step-2', status: 'failed', durationMs: 25, error: 'boom' },
          ],
          captures: [],
          artifacts: {},
        },
        empty: {
          id: 'empty',
          parentId: 'root',
          parentCheckpointId: `${runId}--node--root`,
          checkpointId: `${runId}--node--empty`,
          status: 'passed',
          startedAt: '2026-01-01T00:00:10.000Z',
          finishedAt: '2026-01-01T00:00:10.000Z',
          durationMs: 0,
          steps: [],
          captures: [],
          artifacts: {},
        },
      },
    }
    writeJson(join(stateDir, 'runs', runId, 'manifest.json'), manifest)
    writeJson(join(stateDir, 'runs', 'latest.json'), {
      runId,
      status: 'passed',
      finishedAt: manifest.finishedAt,
      manifestPath: `${runId}/manifest.json`,
    })
    mkdirSync(join(stateDir, 'runs', runId, 'nodes', 'root'), {
      recursive: true,
    })
    writeFileSync(
      join(stateDir, 'runs', runId, 'nodes', 'root', 'viewport.png'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    )
    writeJson(join(stateDir, 'runs', runId, 'nodes', 'root', 'a11y.json'), {
      role: 'document',
    })
    writeFileSync(
      join(stateDir, 'runs', runId, 'nodes', 'root', 'trace.zip'),
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    )

    const fake = createFakeManager()
    const traceCalls: string[] = []
    let traceStops = 0
    const server = await startViewerServer({
      stateDir,
      port: 0,
      tree: defineFlowTree({
        stack: dummyStack,
        flows: [
          { id: 'root', steps: [{ name: 'boot', run() {} }] },
          {
            id: 'child',
            parent: 'root',
            steps: [
              { name: 'step-1', run() {} },
              { name: 'step-2', run() {} },
            ],
          },
          { id: 'empty', parent: 'root', steps: [] },
        ],
      }),
      createLiveSessionManager: async () => fake.manager,
      traceLauncher(tracePath) {
        traceCalls.push(tracePath)
        return {
          pid: 9999,
          stop() {
            traceStops += 1
          },
          onExit() {
            return () => {}
          },
        }
      },
    })

    const sse = await openSseStream(`${server.url}/api/events`)
    try {
      const initialEvents = await sse.waitForCount(1)
      expect(initialEvents[0]).toEqual([])

      const htmlRes = await fetch(`${server.url}/`)
      expect(htmlRes.status).toBe(200)
      expect(htmlRes.headers.get('content-type')).toContain('text/html')
      expect(htmlRes.headers.get('x-content-type-options')).toBe('nosniff')
      expect(await htmlRes.text()).toContain('LumaFlow Contact-Sheet Viewer')

      const jsRes = await fetch(`${server.url}/app.js`)
      expect(jsRes.status).toBe(200)
      expect(jsRes.headers.get('content-type')).toBe(
        'application/javascript; charset=utf-8',
      )

      const traversalA = await rawGetStatus(server.url, '/%2e%2e/server.ts')
      expect([400, 403]).toContain(traversalA)

      const traversalB = await rawGetStatus(
        server.url,
        `/api/runs/${runId}/artifacts/%2e%2e/%2e%2e/latest.json`,
      )
      expect([400, 403]).toContain(traversalB)

      const runsRes = await fetch(`${server.url}/api/runs`)
      expect(runsRes.status).toBe(200)
      expect(
        ((await runsRes.json()) as { latestRunId: string }).latestRunId,
      ).toBe(runId)

      const shotRes = await fetch(
        `${server.url}/api/runs/${runId}/artifacts/nodes/root/viewport.png`,
      )
      expect(shotRes.status).toBe(200)
      expect(shotRes.headers.get('content-type')).toBe('image/png')

      const a11yRes = await fetch(
        `${server.url}/api/runs/${runId}/nodes/root/a11y`,
      )
      expect(a11yRes.status).toBe(200)
      expect(await a11yRes.json()).toEqual({ snapshot: { role: 'document' } })

      const traceRes = await fetch(
        `${server.url}/api/runs/${runId}/nodes/root/trace`,
        { method: 'POST' },
      )
      expect(traceRes.status).toBe(202)
      expect(traceCalls).toHaveLength(1)

      const stepRes = await fetch(`${server.url}/api/sessions/step`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runId, nodeId: 'child' }),
      })
      expect(stepRes.status).toBe(201)
      const stepJson = (await stepRes.json()) as {
        session: LiveSessionSnapshot
      }
      expect(stepJson.session.status).toBe('stepping')

      const afterStepStart = await sse.waitForCount(2)
      expect(afterStepStart[1]).toHaveLength(1)
      expect(afterStepStart[1]![0]!.status).toBe('stepping')

      const takeOverRes = await fetch(
        `${server.url}/api/sessions/${stepJson.session.sessionId}/take-over`,
        { method: 'POST' },
      )
      expect(takeOverRes.status).toBe(200)
      const afterTakeOver = await sse.waitForCount(3)
      expect(afterTakeOver[2]![0]!.status).toBe('handed-over')

      const duplicateTakeOver = await fetch(
        `${server.url}/api/sessions/${stepJson.session.sessionId}/take-over`,
        { method: 'POST' },
      )
      expect(duplicateTakeOver.status).toBe(409)

      // Simulate user closing the browser window directly.
      fake.emitUserClose(stepJson.session.sessionId)
      const afterUserClose = await sse.waitForCount(4)
      expect(afterUserClose[3]).toEqual([])

      // Start manual step replay with explicit slowMoMs and test pause / next-step / play-rest routes.
      const manualRes = await fetch(`${server.url}/api/sessions/step`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          nodeId: 'child',
          slowMoMs: 1000,
          manual: true,
        }),
      })
      expect(manualRes.status).toBe(201)
      const manualJson = (await manualRes.json()) as {
        session: LiveSessionSnapshot
      }
      expect(manualJson.session.status).toBe('paused')
      expect(manualJson.session.nextStep).toBe('step-1')
      expect(fake.stepOpenCalls().at(-1)).toEqual({
        nodeId: 'child',
        slowMoMs: 1000,
        manual: true,
      })

      const pauseWhilePaused = await fetch(
        `${server.url}/api/sessions/${manualJson.session.sessionId}/pause`,
        { method: 'POST' },
      )
      expect(pauseWhilePaused.status).toBe(409)

      const nextStepRes = await fetch(
        `${server.url}/api/sessions/${manualJson.session.sessionId}/next-step`,
        { method: 'POST' },
      )
      expect(nextStepRes.status).toBe(200)
      const nextStepJson = (await nextStepRes.json()) as {
        session: LiveSessionSnapshot
      }
      expect(nextStepJson.session.status).toBe('stepping')
      expect(nextStepJson.session.pausePending).toBe(true)

      const nextWhileStepping = await fetch(
        `${server.url}/api/sessions/${manualJson.session.sessionId}/next-step`,
        { method: 'POST' },
      )
      expect(nextWhileStepping.status).toBe(409)

      const playRestRes = await fetch(
        `${server.url}/api/sessions/${manualJson.session.sessionId}/play-rest`,
        { method: 'POST' },
      )
      expect(playRestRes.status).toBe(200)
      const playRestJson = (await playRestRes.json()) as {
        session: LiveSessionSnapshot
      }
      expect(playRestJson.session.pausePending).toBe(false)

      const duplicatePlayRest = await fetch(
        `${server.url}/api/sessions/${manualJson.session.sessionId}/play-rest`,
        { method: 'POST' },
      )
      expect(duplicatePlayRest.status).toBe(409)

      const pauseSteppingRes = await fetch(
        `${server.url}/api/sessions/${manualJson.session.sessionId}/pause`,
        { method: 'POST' },
      )
      expect(pauseSteppingRes.status).toBe(200)

      await fetch(
        `${server.url}/api/sessions/${manualJson.session.sessionId}/stop`,
        { method: 'POST' },
      )

      const badManualRes = await fetch(`${server.url}/api/sessions/step`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runId, nodeId: 'child', manual: 'yes' }),
      })
      expect(badManualRes.status).toBe(400)

      // Reject 0-step replay and invalid payloads.
      const zeroStepRes = await fetch(`${server.url}/api/sessions/step`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runId, nodeId: 'empty' }),
      })
      expect(zeroStepRes.status).toBe(400)

      const badJsonRes = await fetch(`${server.url}/api/sessions/jump`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{broken',
      })
      expect(badJsonRes.status).toBe(400)

      const bigBodyRes = await fetch(`${server.url}/api/sessions/jump`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ padding: 'x'.repeat(70_000) }),
      })
      expect(bigBodyRes.status).toBe(413)
    } finally {
      sse.close()
      await server.close()
    }

    expect(traceStops).toBe(1)
    expect(fake.closedCount()).toBe(1)
  })

  it('serves empty-state and read-only mode when tree has no stack or runs', async () => {
    const stateDir = makeTempDir()
    const server = await startViewerServer({
      stateDir,
      port: 0,
      tree: defineFlowTree({ flows: [] }),
    })

    try {
      const latestRes = await fetch(`${server.url}/api/runs/latest`)
      expect(latestRes.status).toBe(200)
      expect(await latestRes.json()).toEqual({ run: null, sessions: [] })

      const jumpRes = await fetch(`${server.url}/api/sessions/jump`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ nodeId: 'root' }),
      })
      expect(jumpRes.status).toBe(400)
      expect(await jumpRes.json()).toEqual({
        error: 'Flow tree does not define a stack',
      })
    } finally {
      await server.close()
    }
  })
})
