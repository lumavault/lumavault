import type { Browser, BrowserContextOptions } from 'playwright'

import {
  attachVirtualAuthenticator,
  restoreBrowserState,
} from '../fork/browser'
import type { ForkManager } from '../fork/manager'
import type { RunningBranch, VirtualAuthenticatorHandle } from '../fork/types'
import {
  captureMidFlow,
  captureNodeEndArtifacts,
  nodeArtifactsDir,
  nodeCheckpointIdForRun,
  saveNodeTrace,
} from './artifacts'
import type {
  BrowserSessionHandle,
  CaptureArtifacts,
  FlowNode,
  NodeArtifacts,
  NodeRunResult,
  NodeStatus,
  RunnerBrowserAdapter,
  StepContext,
  StepRunResult,
} from './types'

function formatError(err: unknown): string {
  if (err instanceof AggregateError) {
    const inner = err.errors.map((e) => formatError(e)).join('; ')
    return inner ? `${err.message}: ${inner}` : err.message
  }
  if (err instanceof Error) {
    return err.message || err.name
  }
  return String(err)
}

function isHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export async function createPlaywrightBrowserAdapter(): Promise<RunnerBrowserAdapter> {
  const { chromium } = await import('playwright')
  const browser: Browser = await chromium.launch({ headless: true })

  return {
    async createSession({ checkpoint, origins, contextOptions }) {
      if (checkpoint.browserState) {
        const restored = await restoreBrowserState(
          browser,
          checkpoint.browserState,
          origins,
          {
            ...(contextOptions ? { contextOptions } : {}),
            navigate: false,
          },
        )
        return {
          context: restored.context,
          page: restored.page,
          initialUrl: restored.currentUrl,
          ...(restored.authenticator
            ? { authenticator: restored.authenticator }
            : {}),
        }
      }

      const context = await browser.newContext(contextOptions)
      const page = await context.newPage()
      return { context, page }
    },
    attachVirtualAuthenticator(context, page) {
      return attachVirtualAuthenticator(context, page)
    },
    async close() {
      await browser.close()
    },
  }
}

export function buildSkippedNodeResult<THandles>(
  node: FlowNode<THandles>,
): NodeRunResult {
  return {
    id: node.id,
    ...(node.title !== undefined ? { title: node.title } : {}),
    parentId: node.parent ?? null,
    parentCheckpointId: null,
    checkpointId: null,
    status: 'skipped',
    startedAt: null,
    finishedAt: null,
    durationMs: 0,
    steps: node.steps.map((step) => ({
      name: step.name,
      status: 'skipped',
      durationMs: 0,
    })),
    captures: [],
    artifacts: {},
  }
}

function fillSkippedSteps<THandles>(
  node: FlowNode<THandles>,
  stepResults: StepRunResult[],
): void {
  for (let i = stepResults.length; i < node.steps.length; i++) {
    const remaining = node.steps[i]
    if (!remaining) continue
    stepResults.push({ name: remaining.name, status: 'skipped', durationMs: 0 })
  }
}

async function runNodeSteps<THandles>(
  node: FlowNode<THandles>,
  session: BrowserSessionHandle,
  stepCtx: StepContext<THandles>,
  stepResults: StepRunResult[],
): Promise<void> {
  for (const step of node.steps) {
    const stepStart = performance.now()
    let grouped = false
    try {
      if (typeof session.context.tracing.group === 'function') {
        await session.context.tracing.group(step.name)
        grouped = true
      }
      await step.run(stepCtx)
      stepResults.push({
        name: step.name,
        status: 'passed',
        durationMs: Math.max(0, Math.round(performance.now() - stepStart)),
      })
    } catch (err) {
      stepResults.push({
        name: step.name,
        status: 'failed',
        durationMs: Math.max(0, Math.round(performance.now() - stepStart)),
        error: formatError(err),
      })
      fillSkippedSteps(node, stepResults)
      throw err
    } finally {
      if (grouped && typeof session.context.tracing.groupEnd === 'function') {
        await session.context.tracing.groupEnd().catch(() => {})
      }
    }
  }
}

export async function executeNode<THandles>(params: {
  readonly node: FlowNode<THandles>
  readonly parentCheckpointId: string
  readonly runId: string
  readonly runDir: string
  readonly manager: ForkManager<THandles>
  readonly browserAdapter: RunnerBrowserAdapter
  readonly browserContextOptions?: BrowserContextOptions
}): Promise<NodeRunResult> {
  const {
    node,
    parentCheckpointId,
    runId,
    runDir,
    manager,
    browserAdapter,
    browserContextOptions,
  } = params

  const startedAt = new Date().toISOString()
  const startTime = performance.now()
  const nodeDir = nodeArtifactsDir(runDir, node.id)
  const stepResults: StepRunResult[] = []
  const captures: CaptureArtifacts[] = []

  let branch: RunningBranch<THandles> | undefined
  let session: BrowserSessionHandle | undefined
  let authenticator: VirtualAuthenticatorHandle | undefined
  let authenticatorPromise: Promise<VirtualAuthenticatorHandle> | undefined
  let tracingStarted = false
  let tracingStopped = false
  let branchConsumedByCheckpoint = false
  let contextClosed = false
  let artifacts: NodeArtifacts = {}
  let checkpointId: string | null = null
  let nodeError: string | undefined
  let status: NodeStatus = 'passed'
  let captureIndex = 0

  try {
    const loadedParent = await manager.readCheckpoint(parentCheckpointId)
    branch = await manager.fork(parentCheckpointId, { leaseParent: true })

    session = await browserAdapter.createSession({
      checkpoint: loadedParent,
      origins: branch.origins,
      ...(browserContextOptions
        ? { contextOptions: browserContextOptions }
        : {}),
    })
    authenticator = session.authenticator

    await session.context.tracing.start({ screenshots: true, snapshots: true })
    tracingStarted = true

    if (session.initialUrl && isHttpUrl(session.initialUrl)) {
      await session.page.goto(session.initialUrl)
    }

    const activeSession = session
    const activeBranch = branch

    const stepCtx: StepContext<THandles> = {
      page: activeSession.page,
      context: activeSession.context,
      branch: activeBranch,
      async capture(label: string): Promise<CaptureArtifacts> {
        captureIndex += 1
        const captured = await captureMidFlow(
          activeSession.page,
          nodeDir,
          runDir,
          captureIndex,
          label,
        )
        captures.push(captured)
        return captured
      },
      ensureVirtualAuthenticator(): Promise<VirtualAuthenticatorHandle> {
        if (authenticator) return Promise.resolve(authenticator)
        if (!authenticatorPromise) {
          authenticatorPromise = browserAdapter
            .attachVirtualAuthenticator(
              activeSession.context,
              activeSession.page,
            )
            .then((handle) => {
              authenticator = handle
              return handle
            })
            .catch((err) => {
              authenticatorPromise = undefined
              throw err
            })
        }
        return authenticatorPromise
      },
    }

    await runNodeSteps(node, activeSession, stepCtx, stepResults)

    artifacts = await captureNodeEndArtifacts(
      activeSession.page,
      nodeDir,
      runDir,
      { bestEffort: false },
    )

    // Stop tracing before saveCheckpoint closes the browser context.
    const trace = await saveNodeTrace(activeSession.context, nodeDir, runDir)
    tracingStopped = true
    artifacts = { ...artifacts, trace }

    const targetCheckpointId = nodeCheckpointIdForRun(runId, node.id)
    branchConsumedByCheckpoint = true
    await manager.saveCheckpoint(activeBranch, {
      id: targetCheckpointId,
      context: activeSession.context,
      page: activeSession.page,
      ...(authenticator ? { authenticator } : {}),
    })
    contextClosed = true
    checkpointId = targetCheckpointId
  } catch (err) {
    status = 'failed'
    nodeError = formatError(err)
    checkpointId = null
    fillSkippedSteps(node, stepResults)

    if (session && !contextClosed) {
      if (
        !artifacts.viewportScreenshot &&
        !artifacts.fullPageScreenshot &&
        !artifacts.a11ySnapshot
      ) {
        const failureArtifacts = await captureNodeEndArtifacts(
          session.page,
          nodeDir,
          runDir,
          { bestEffort: true },
        )
        artifacts = { ...artifacts, ...failureArtifacts }
      }

      if (tracingStarted && !tracingStopped) {
        try {
          const trace = await saveNodeTrace(session.context, nodeDir, runDir)
          tracingStopped = true
          artifacts = { ...artifacts, trace }
        } catch {
          // Ignore trace save errors when the browser context is already broken.
        }
      }
    }
  } finally {
    if (session && !contextClosed) {
      await authenticator?.detach().catch(() => {})
      await session.context.close().catch(() => {})
      contextClosed = true
    }
    if (branch && !branchConsumedByCheckpoint) {
      await manager.teardownBranch(branch).catch(() => {})
    }
  }

  return {
    id: node.id,
    ...(node.title !== undefined ? { title: node.title } : {}),
    parentId: node.parent ?? null,
    parentCheckpointId,
    checkpointId,
    status,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Math.max(0, Math.round(performance.now() - startTime)),
    ...(nodeError !== undefined ? { error: nodeError } : {}),
    steps: stepResults,
    captures,
    artifacts,
  }
}
