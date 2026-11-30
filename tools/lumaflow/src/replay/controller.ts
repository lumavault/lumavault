import type { ForkManager } from '#/fork/manager'
import type { RunningBranch, VirtualAuthenticatorHandle } from '#/fork/types'
import { safePageUrl, type StepLoopController } from './step-loop'
import type {
  LiveBrowserHandle,
  LiveSession,
  LiveSessionSnapshot,
  LiveSessionStatus,
  ReplayMode,
} from './types'

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
}

function createDeferred<T>(): Deferred<T> {
  let resolveFn!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolveFn = res
  })
  return { promise, resolve: resolveFn }
}

export interface SessionControllerParams<THandles> {
  readonly sessionId: string
  readonly mode: ReplayMode
  readonly checkpointId: string
  readonly nodeId?: string
  readonly parentCheckpointId?: string
  readonly totalSteps: number
  readonly initialStatus: LiveSessionStatus
  readonly branch: RunningBranch<THandles>
  readonly browserHandle: LiveBrowserHandle
  readonly forkManager: ForkManager<THandles>
  readonly ownsForkManager: boolean
  readonly onStateChange?: (snapshot: LiveSessionSnapshot) => void
}

export interface InternalSessionController<THandles>
  extends StepLoopController<THandles> {
  readonly session: LiveSession<THandles>
}

export function createSessionController<THandles>(
  params: SessionControllerParams<THandles>,
): InternalSessionController<THandles> {
  const listeners = new Set<(snapshot: LiveSessionSnapshot) => void>()
  if (params.onStateChange) {
    listeners.add(params.onStateChange)
  }

  let snapshot: LiveSessionSnapshot = {
    sessionId: params.sessionId,
    ...(params.nodeId !== undefined ? { nodeId: params.nodeId } : {}),
    mode: params.mode,
    status: params.initialStatus,
    checkpointId: params.checkpointId,
    ...(params.parentCheckpointId !== undefined
      ? { parentCheckpointId: params.parentCheckpointId }
      : {}),
    currentStep: null,
    completedSteps: [],
    totalSteps: params.totalSteps,
    origins: params.branch.origins,
    ...(params.branch.origins.portal
      ? { portalUrl: params.branch.origins.portal }
      : {}),
    currentUrl: safePageUrl(params.browserHandle),
    startedAt: new Date().toISOString(),
  }

  const readyDeferred = createDeferred<LiveSessionSnapshot>()
  const closedDeferred = createDeferred<LiveSessionSnapshot>()
  let readySettled = false
  let stopRequested = false
  let takeOverRequested = false
  let stopPromise: Promise<void> | undefined
  let lazyAuthenticator: VirtualAuthenticatorHandle | undefined

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener(snapshot)
      } catch {
        // Isolate subscriber errors so state updates and teardown never abort.
      }
    }
  }

  const updateState = (
    patch: Partial<LiveSessionSnapshot>,
  ): LiveSessionSnapshot => {
    snapshot = { ...snapshot, ...patch }
    emit()
    return snapshot
  }

  const markReady = () => {
    if (readySettled) return
    readySettled = true
    readyDeferred.resolve(snapshot)
  }

  let detachUserClose: () => void = () => {}

  const stop = (): Promise<void> => {
    if (!stopPromise) {
      stopPromise = (async () => {
        stopRequested = true
        detachUserClose()
        const errors: unknown[] = []

        await lazyAuthenticator?.detach().catch(() => {})
        await params.browserHandle.close().catch((err) => errors.push(err))
        await params.forkManager
          .teardownBranch(params.branch)
          .catch((err) => errors.push(err))
        if (params.ownsForkManager) {
          await params.forkManager.close().catch((err) => errors.push(err))
        }

        const finalSnapshot = updateState({
          status: 'stopped',
          currentStep: null,
          stoppedAt: new Date().toISOString(),
        })
        markReady()
        closedDeferred.resolve(finalSnapshot)

        if (errors.length === 1) throw errors[0]
        if (errors.length > 1) {
          throw new AggregateError(errors, 'errors during live session teardown')
        }
      })()
    }
    return stopPromise
  }

  detachUserClose = params.browserHandle.onUserClose(() => {
    void stop().catch(() => {})
  })

  if (params.initialStatus === 'ready') {
    markReady()
  }

  const session: LiveSession<THandles> = {
    sessionId: params.sessionId,
    ...(params.nodeId !== undefined ? { nodeId: params.nodeId } : {}),
    mode: params.mode,
    branch: params.branch,
    ...(params.branch.origins.portal
      ? { portalUrl: params.branch.origins.portal }
      : {}),
    getState: () => snapshot,
    onStateChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    takeOver(): boolean {
      if (params.mode !== 'step') return false
      if (snapshot.status !== 'stepping' || takeOverRequested || stopRequested) {
        return false
      }
      takeOverRequested = true
      return true
    },
    stop,
    waitUntilReady: () => readyDeferred.promise,
    waitUntilClosed: () => closedDeferred.promise,
  }

  return {
    session,
    branch: params.branch,
    isStopRequested: () => stopRequested,
    isTakeOverRequested: () => takeOverRequested,
    setLazyAuthenticator: (handle) => {
      lazyAuthenticator = handle
    },
    updateState,
    markReady,
  }
}
