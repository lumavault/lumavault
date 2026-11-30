import { resolve } from 'node:path'

import { DEFAULT_STATE_DIR_NAME } from '#/fork/constants'
import { createForkManager } from '#/fork/manager'
import { openLiveSession, replayNodeFromParent } from './session'
import type {
  LiveSession,
  LiveSessionManager,
  LiveSessionManagerOptions,
  LiveSessionSnapshot,
  OpenJumpSessionParams,
  OpenStepReplaySessionParams,
} from './types'

export async function createLiveSessionManager<
  THandles = Record<string, unknown>,
>(
  options: LiveSessionManagerOptions<THandles>,
): Promise<LiveSessionManager<THandles>> {
  const stateDir = resolve(options.stateDir ?? DEFAULT_STATE_DIR_NAME)
  const create = options.createForkManager ?? createForkManager

  // Share one ForkManager across concurrent viewer sessions so sweepOrphans runs once on startup.
  const forkManager = await create({
    stateDir,
    stack: options.stack,
    leaseKind: 'session',
    sweepOnStart: options.sweepOnStart ?? true,
    installSignalHandlers: false,
    ...(options.dbPrefix !== undefined ? { dbPrefix: options.dbPrefix } : {}),
  })

  const sessions = new Map<string, LiveSession<THandles>>()
  const changeListeners = new Set<(sessions: LiveSessionSnapshot[]) => void>()
  let closed = false
  let closePromise: Promise<void> | undefined

  const snapshotList = (): LiveSessionSnapshot[] =>
    [...sessions.values()].map((session) => session.getState())

  const emitChange = () => {
    const snapshots = snapshotList()
    for (const listener of [...changeListeners]) {
      listener(snapshots)
    }
  }

  const trackSession = (session: LiveSession<THandles>): LiveSession<THandles> => {
    sessions.set(session.sessionId, session)
    const unsubscribe = session.onStateChange((snapshot) => {
      if (snapshot.status === 'stopped') {
        sessions.delete(session.sessionId)
        unsubscribe()
      }
      emitChange()
    })
    emitChange()
    return session
  }

  const assertOpen = () => {
    if (closed) {
      throw new Error('live session manager is closed')
    }
  }

  const stopAll = async (): Promise<void> => {
    const active = [...sessions.values()]
    await Promise.allSettled(active.map((session) => session.stop()))
  }

  return {
    async openJumpSession(
      params: OpenJumpSessionParams,
    ): Promise<LiveSession<THandles>> {
      assertOpen()
      const headless = params.headless ?? options.headless
      const contextOptions = params.contextOptions ?? options.contextOptions
      const session = await openLiveSession({
        stack: options.stack,
        stateDir,
        forkManager,
        ...(options.browserAdapter
          ? { browserAdapter: options.browserAdapter }
          : {}),
        ...(params.checkpointId !== undefined
          ? { checkpointId: params.checkpointId }
          : {}),
        ...(params.nodeId !== undefined ? { nodeId: params.nodeId } : {}),
        ...(params.runId !== undefined ? { runId: params.runId } : {}),
        ...(params.slowMoMs !== undefined ? { slowMoMs: params.slowMoMs } : {}),
        ...(headless !== undefined ? { headless } : {}),
        ...(contextOptions ? { contextOptions } : {}),
      })
      return trackSession(session)
    },

    async openStepReplaySession(
      params: OpenStepReplaySessionParams<THandles>,
    ): Promise<LiveSession<THandles>> {
      assertOpen()
      const headless = params.headless ?? options.headless
      const overlay = params.overlay ?? options.overlay
      const slowMoMs = params.slowMoMs ?? options.defaultSlowMoMs
      const contextOptions = params.contextOptions ?? options.contextOptions
      const session = await replayNodeFromParent({
        tree: params.tree,
        nodeId: params.nodeId,
        stateDir,
        forkManager,
        ...(options.browserAdapter
          ? { browserAdapter: options.browserAdapter }
          : {}),
        ...(params.checkpointId !== undefined
          ? { checkpointId: params.checkpointId }
          : {}),
        ...(params.runId !== undefined ? { runId: params.runId } : {}),
        ...(slowMoMs !== undefined ? { slowMoMs } : {}),
        ...(headless !== undefined ? { headless } : {}),
        ...(overlay !== undefined ? { overlay } : {}),
        ...(contextOptions ? { contextOptions } : {}),
        ...(params.onCapture ? { onCapture: params.onCapture } : {}),
      })
      return trackSession(session)
    },

    listSessions: snapshotList,
    getSession: (sessionId) => sessions.get(sessionId),
    takeOver: (sessionId) => sessions.get(sessionId)?.takeOver() ?? false,
    async stop(sessionId: string): Promise<void> {
      const session = sessions.get(sessionId)
      if (!session) return
      await session.stop()
    },
    stopAll,
    onChange(listener) {
      changeListeners.add(listener)
      return () => {
        changeListeners.delete(listener)
      }
    },
    close(): Promise<void> {
      if (!closePromise) {
        closePromise = (async () => {
          closed = true
          await stopAll()
          changeListeners.clear()
          await forkManager.close()
        })()
      }
      return closePromise
    },
  }
}
