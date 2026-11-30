import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import { DEFAULT_STATE_DIR_NAME } from '#/fork/constants'
import { createForkManager, type ForkManager } from '#/fork/manager'
import type { RunningBranch, StackDefinition } from '#/fork/types'

import { createLiveBrowserAdapter } from './browser'
import { DEFAULT_REPLAY_SLOW_MO_MS } from './constants'
import { createSessionController } from './controller'
import {
  resolveInitialNavigationUrl,
  resolveJumpTarget,
  resolveStepReplayTarget,
} from './resolve'
import { formatReplayError, runStepsLoop } from './step-loop'
import type {
  LiveBrowserHandle,
  LiveSession,
  OpenLiveSessionOptions,
  ReplayBrowserAdapter,
  ReplayNodeFromParentOptions,
} from './types'

async function acquireForkManager<THandles>(options: {
  readonly stateDir: string
  readonly stack: StackDefinition<THandles>
  readonly sweepOnStart?: boolean
  readonly dbPrefix?: string
  readonly forkManager?: ForkManager<THandles>
  readonly createForkManager?: OpenLiveSessionOptions<THandles>['createForkManager']
}): Promise<{
  readonly forkManager: ForkManager<THandles>
  readonly ownsForkManager: boolean
}> {
  if (options.forkManager) {
    return { forkManager: options.forkManager, ownsForkManager: false }
  }
  const create = options.createForkManager ?? createForkManager
  const forkManager = await create({
    stateDir: options.stateDir,
    stack: options.stack,
    leaseKind: 'session',
    sweepOnStart: options.sweepOnStart ?? true,
    installSignalHandlers: false,
    ...(options.dbPrefix !== undefined ? { dbPrefix: options.dbPrefix } : {}),
  })
  return { forkManager, ownsForkManager: true }
}

async function cleanupFailedStartup<THandles>(params: {
  readonly browserHandle?: LiveBrowserHandle
  readonly branch?: RunningBranch<THandles>
  readonly forkManager?: ForkManager<THandles>
  readonly ownsForkManager: boolean
}): Promise<void> {
  await params.browserHandle?.close().catch(() => {})
  if (params.branch && params.forkManager) {
    await params.forkManager.teardownBranch(params.branch).catch(() => {})
  }
  if (params.ownsForkManager && params.forkManager) {
    await params.forkManager.close().catch(() => {})
  }
}

export async function openLiveSession<THandles = Record<string, unknown>>(
  options: OpenLiveSessionOptions<THandles>,
): Promise<LiveSession<THandles>> {
  const stateDir = resolve(options.stateDir ?? DEFAULT_STATE_DIR_NAME)
  const target = await resolveJumpTarget({
    stateDir,
    ...(options.checkpointId !== undefined
      ? { checkpointId: options.checkpointId }
      : {}),
    ...(options.nodeId !== undefined ? { nodeId: options.nodeId } : {}),
    ...(options.runId !== undefined ? { runId: options.runId } : {}),
  })

  const { forkManager, ownsForkManager } = await acquireForkManager({
    stateDir,
    stack: options.stack,
    ...(options.sweepOnStart !== undefined
      ? { sweepOnStart: options.sweepOnStart }
      : {}),
    ...(options.dbPrefix !== undefined ? { dbPrefix: options.dbPrefix } : {}),
    ...(options.forkManager !== undefined
      ? { forkManager: options.forkManager }
      : {}),
    ...(options.createForkManager !== undefined
      ? { createForkManager: options.createForkManager }
      : {}),
  })

  let branch: RunningBranch<THandles> | undefined
  let browserHandle: LiveBrowserHandle | undefined

  try {
    const loadedCheckpoint = await forkManager.readCheckpoint(
      target.checkpointId,
    )
    branch = await forkManager.fork(target.checkpointId, { leaseParent: true })
    const initialUrl = resolveInitialNavigationUrl(
      loadedCheckpoint.browserState,
      branch.origins,
    )
    const adapter: ReplayBrowserAdapter =
      options.browserAdapter ?? createLiveBrowserAdapter()

    browserHandle = await adapter.launchSession({
      checkpoint: loadedCheckpoint,
      origins: branch.origins,
      ...(initialUrl !== undefined ? { initialUrl } : {}),
      ...(options.slowMoMs !== undefined ? { slowMoMs: options.slowMoMs } : {}),
      ...(options.headless !== undefined ? { headless: options.headless } : {}),
      ...(options.contextOptions
        ? { contextOptions: options.contextOptions }
        : {}),
      overlay: false,
    })

    const controller = createSessionController({
      sessionId: `live-${randomBytes(6).toString('hex')}`,
      mode: 'jump',
      checkpointId: target.checkpointId,
      ...(target.nodeId !== undefined ? { nodeId: target.nodeId } : {}),
      totalSteps: 0,
      initialStatus: 'ready',
      branch,
      browserHandle,
      forkManager,
      ownsForkManager,
      ...(options.onStateChange
        ? { onStateChange: options.onStateChange }
        : {}),
    })

    try {
      options.onStateChange?.(controller.session.getState())
    } catch {
      // Isolate subscriber errors during startup.
    }
    return controller.session
  } catch (err) {
    await cleanupFailedStartup({
      browserHandle,
      branch,
      forkManager,
      ownsForkManager,
    })
    throw err
  }
}

export async function replayNodeFromParent<THandles = Record<string, unknown>>(
  options: ReplayNodeFromParentOptions<THandles>,
): Promise<LiveSession<THandles>> {
  if (!options.tree.stack) {
    throw new Error('flow tree must define a stack for live replay')
  }

  const stateDir = resolve(options.stateDir ?? DEFAULT_STATE_DIR_NAME)
  const { node, parentCheckpointId } = await resolveStepReplayTarget({
    stateDir,
    tree: options.tree,
    nodeId: options.nodeId,
    ...(options.checkpointId !== undefined
      ? { checkpointId: options.checkpointId }
      : {}),
    ...(options.runId !== undefined ? { runId: options.runId } : {}),
  })

  const { forkManager, ownsForkManager } = await acquireForkManager({
    stateDir,
    stack: options.tree.stack,
    ...(options.sweepOnStart !== undefined
      ? { sweepOnStart: options.sweepOnStart }
      : {}),
    ...(options.dbPrefix !== undefined ? { dbPrefix: options.dbPrefix } : {}),
    ...(options.forkManager !== undefined
      ? { forkManager: options.forkManager }
      : {}),
    ...(options.createForkManager !== undefined
      ? { createForkManager: options.createForkManager }
      : {}),
  })

  let branch: RunningBranch<THandles> | undefined
  let browserHandle: LiveBrowserHandle | undefined

  try {
    const loadedParent = await forkManager.readCheckpoint(parentCheckpointId)
    branch = await forkManager.fork(parentCheckpointId, { leaseParent: true })
    const initialUrl = resolveInitialNavigationUrl(
      loadedParent.browserState,
      branch.origins,
    )
    const adapter: ReplayBrowserAdapter =
      options.browserAdapter ?? createLiveBrowserAdapter()
    const slowMoMs = options.slowMoMs ?? DEFAULT_REPLAY_SLOW_MO_MS
    const overlayEnabled = options.overlay !== false

    browserHandle = await adapter.launchSession({
      checkpoint: loadedParent,
      origins: branch.origins,
      ...(initialUrl !== undefined ? { initialUrl } : {}),
      slowMoMs,
      ...(options.headless !== undefined ? { headless: options.headless } : {}),
      ...(options.contextOptions
        ? { contextOptions: options.contextOptions }
        : {}),
      overlay: overlayEnabled,
    })

    const startPaused = options.manual === true && node.steps.length > 0
    const controller = createSessionController({
      sessionId: `live-${randomBytes(6).toString('hex')}`,
      mode: 'step',
      checkpointId: parentCheckpointId,
      parentCheckpointId,
      nodeId: node.id,
      totalSteps: node.steps.length,
      initialStatus:
        node.steps.length === 0 ? 'ready' : startPaused ? 'paused' : 'stepping',
      initialNextStep: startPaused ? (node.steps[0]?.name ?? null) : null,
      manual: startPaused,
      branch,
      browserHandle,
      forkManager,
      ownsForkManager,
      ...(options.onStateChange
        ? { onStateChange: options.onStateChange }
        : {}),
    })

    try {
      options.onStateChange?.(controller.session.getState())
    } catch {
      // Isolate subscriber errors during startup.
    }

    if (node.steps.length > 0) {
      void runStepsLoop({
        node,
        browserHandle,
        overlayEnabled,
        controller,
        onPauseFromHud: () => {
          controller.session.pause()
        },
        onNextStepFromHud: () => {
          controller.session.nextStep()
        },
        onPlayRestFromHud: () => {
          controller.session.playRest()
        },
        onTakeOverFromHud: () => {
          controller.session.takeOver()
        },
        ...(options.onCapture ? { onCapture: options.onCapture } : {}),
      }).catch((err) => {
        if (!controller.isStopRequested()) {
          controller.updateState({
            status: 'error',
            currentStep: null,
            nextStep: null,
            pausePending: false,
            error: formatReplayError(err),
          })
          controller.markReady()
        }
      })
    }

    return controller.session
  } catch (err) {
    await cleanupFailedStartup({
      browserHandle,
      branch,
      forkManager,
      ownsForkManager,
    })
    throw err
  }
}
