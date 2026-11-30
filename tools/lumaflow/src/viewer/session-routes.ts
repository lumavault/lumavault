import type { IncomingMessage, ServerResponse } from 'node:http'
import { assertCheckpointId, readCheckpoint } from '#/fork/checkpoint'
import { resolveJumpTarget, resolveStepReplayTarget } from '#/replay/resolve'
import type { LiveSessionManager } from '#/replay/types'
import { assertRunId } from '#/runner/artifacts'
import { assertNodeId } from '#/runner/graph'
import type { FlowTree } from '#/runner/types'

import { MAX_JSON_BODY_BYTES } from './constants'
import { sendJson, ViewerPathError } from './files'

export class HttpRouteError extends Error {
  readonly statusCode: number

  constructor(message: string, statusCode: number) {
    super(message)
    this.name = 'HttpRouteError'
    this.statusCode = statusCode
  }
}

export function decodePathSegment(segment: string): string {
  let decoded: string
  try {
    decoded = decodeURIComponent(segment)
  } catch {
    throw new HttpRouteError('malformed URI encoding', 400)
  }
  if (
    decoded.length === 0 ||
    decoded.includes('\0') ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    decoded === '.' ||
    decoded === '..'
  ) {
    throw new ViewerPathError('invalid path segment', 403)
  }
  return decoded
}

export function assertRouteId(
  check: (value: string) => void,
  value: string,
): void {
  try {
    check(value)
  } catch (err) {
    throw new HttpRouteError(
      err instanceof Error ? err.message : String(err),
      400,
    )
  }
}

async function readJsonBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
    totalBytes += buf.byteLength
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new HttpRouteError('request body exceeds maximum size', 413)
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (raw.length === 0) {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new HttpRouteError('invalid JSON request body', 400)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpRouteError('request body must be a JSON object', 400)
  }
  return parsed as Record<string, unknown>
}

function parseOptionalString(
  body: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = body[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0) {
    throw new HttpRouteError(`${key} must be a non-empty string`, 400)
  }
  return value
}

function parseOptionalSlowMo(
  body: Record<string, unknown>,
): number | undefined {
  const value = body.slowMoMs
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new HttpRouteError('slowMoMs must be a non-negative integer', 400)
  }
  return value
}

function parseOptionalBoolean(
  body: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const value = body[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    throw new HttpRouteError(`${key} must be a boolean`, 400)
  }
  return value
}

async function assertCheckpointOnDisk(
  stateDir: string,
  checkpointId: string,
): Promise<void> {
  try {
    await readCheckpoint(stateDir, checkpointId)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new HttpRouteError(
        `checkpoint ${checkpointId} is not available on disk`,
        400,
      )
    }
    throw err
  }
}

export async function handleSessionRoutes<THandles>(params: {
  readonly method: string
  readonly rawPathname: string
  readonly req: IncomingMessage
  readonly res: ServerResponse
  readonly stateDir: string
  readonly tree: FlowTree<THandles>
  readonly sessionManager?: LiveSessionManager<THandles>
}): Promise<boolean> {
  const { method, rawPathname, req, res, stateDir, tree, sessionManager } =
    params

  if (method === 'GET' && rawPathname === '/api/sessions') {
    sendJson(res, 200, {
      sessions: sessionManager?.listSessions() ?? [],
    })
    return true
  }

  if (method === 'POST' && rawPathname === '/api/sessions/jump') {
    if (!sessionManager) {
      throw new HttpRouteError('Flow tree does not define a stack', 400)
    }
    const body = await readJsonBody(req)
    const runId = parseOptionalString(body, 'runId')
    const nodeId = parseOptionalString(body, 'nodeId')
    const checkpointId = parseOptionalString(body, 'checkpointId')
    const slowMoMs = parseOptionalSlowMo(body)
    if (runId !== undefined) assertRouteId(assertRunId, runId)
    if (nodeId !== undefined) assertRouteId(assertNodeId, nodeId)
    if (checkpointId !== undefined) {
      assertRouteId(assertCheckpointId, checkpointId)
    }

    let targetCheckpointId: string
    try {
      const target = await resolveJumpTarget({
        stateDir,
        ...(checkpointId !== undefined ? { checkpointId } : {}),
        ...(nodeId !== undefined ? { nodeId } : {}),
        ...(runId !== undefined ? { runId } : {}),
      })
      targetCheckpointId = target.checkpointId
    } catch (err) {
      throw new HttpRouteError(
        err instanceof Error ? err.message : String(err),
        400,
      )
    }
    await assertCheckpointOnDisk(stateDir, targetCheckpointId)

    const session = await sessionManager.openJumpSession({
      ...(checkpointId !== undefined ? { checkpointId } : {}),
      ...(nodeId !== undefined ? { nodeId } : {}),
      ...(runId !== undefined ? { runId } : {}),
      ...(slowMoMs !== undefined ? { slowMoMs } : {}),
    })
    sendJson(res, 201, { session: session.getState() })
    return true
  }

  if (method === 'POST' && rawPathname === '/api/sessions/step') {
    if (!sessionManager) {
      throw new HttpRouteError('Flow tree does not define a stack', 400)
    }
    const body = await readJsonBody(req)
    const runId = parseOptionalString(body, 'runId')
    const nodeId = parseOptionalString(body, 'nodeId')
    const checkpointId = parseOptionalString(body, 'checkpointId')
    const slowMoMs = parseOptionalSlowMo(body)
    const manual = parseOptionalBoolean(body, 'manual')
    if (!nodeId) {
      throw new HttpRouteError('nodeId is required for step replay', 400)
    }
    assertRouteId(assertNodeId, nodeId)
    if (runId !== undefined) assertRouteId(assertRunId, runId)
    if (checkpointId !== undefined) {
      assertRouteId(assertCheckpointId, checkpointId)
    }

    let parentCheckpointId: string
    let stepCount: number
    try {
      const target = await resolveStepReplayTarget({
        stateDir,
        tree,
        nodeId,
        ...(checkpointId !== undefined ? { checkpointId } : {}),
        ...(runId !== undefined ? { runId } : {}),
      })
      parentCheckpointId = target.parentCheckpointId
      stepCount = target.node.steps.length
    } catch (err) {
      throw new HttpRouteError(
        err instanceof Error ? err.message : String(err),
        400,
      )
    }
    if (stepCount === 0) {
      throw new HttpRouteError('Node has no steps to replay', 400)
    }
    await assertCheckpointOnDisk(stateDir, parentCheckpointId)

    const session = await sessionManager.openStepReplaySession({
      tree,
      nodeId,
      ...(checkpointId !== undefined ? { checkpointId } : {}),
      ...(runId !== undefined ? { runId } : {}),
      ...(slowMoMs !== undefined ? { slowMoMs } : {}),
      ...(manual !== undefined ? { manual } : {}),
    })
    sendJson(res, 201, { session: session.getState() })
    return true
  }

  if (!rawPathname.startsWith('/api/sessions/')) {
    return false
  }

  const rest = rawPathname.slice('/api/sessions/'.length)
  const slash = rest.indexOf('/')
  if (slash !== -1 && method === 'POST') {
    const sessionId = decodePathSegment(rest.slice(0, slash))
    const action = rest.slice(slash + 1)
    const session = sessionManager?.getSession(sessionId)
    if (!session) {
      throw new HttpRouteError(`session not found: ${sessionId}`, 404)
    }
    if (action === 'pause') {
      const ok = sessionManager!.pause(sessionId)
      if (!ok) {
        sendJson(res, 409, {
          error: 'session cannot be paused right now',
          session: session.getState(),
        })
        return true
      }
      sendJson(res, 200, { ok: true, session: session.getState() })
      return true
    }
    if (action === 'next-step') {
      const ok = sessionManager!.nextStep(sessionId)
      if (!ok) {
        sendJson(res, 409, {
          error: 'session is not currently paused',
          session: session.getState(),
        })
        return true
      }
      sendJson(res, 200, { ok: true, session: session.getState() })
      return true
    }
    if (action === 'play-rest') {
      const ok = sessionManager!.playRest(sessionId)
      if (!ok) {
        sendJson(res, 409, {
          error: 'session is not currently paused or pausing',
          session: session.getState(),
        })
        return true
      }
      sendJson(res, 200, { ok: true, session: session.getState() })
      return true
    }
    if (action === 'take-over') {
      const ok = sessionManager!.takeOver(sessionId)
      if (!ok) {
        sendJson(res, 409, {
          error: 'session is not currently stepping or paused',
          session: session.getState(),
        })
        return true
      }
      sendJson(res, 200, { ok: true, session: session.getState() })
      return true
    }
    if (action === 'stop') {
      await sessionManager!.stop(sessionId)
      sendJson(res, 200, { ok: true })
      return true
    }
  }

  throw new HttpRouteError('not found', 404)
}
