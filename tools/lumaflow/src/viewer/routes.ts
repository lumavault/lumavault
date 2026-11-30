import type { IncomingMessage, ServerResponse } from 'node:http'

import type { LiveSessionManager } from '#/replay/types'
import { assertRunId, readRunManifest } from '#/runner/artifacts'
import { assertNodeId } from '#/runner/graph'
import type { FlowTree } from '#/runner/types'
import { VIEWER_PUBLIC_DIR } from './constants'
import {
  resolveRunArtifactPath,
  resolveSafeChildPath,
  sendJson,
  serveStaticFile,
  ViewerPathError,
} from './files'
import { listRuns, readLatestRunView, readNodeA11ySnapshot, readRunView } from './runs'
import {
  assertRouteId,
  decodePathSegment,
  handleSessionRoutes,
  HttpRouteError,
} from './session-routes'
import type { SseHub } from './sse'
import type { TraceRegistry } from './types'

function splitRawUrl(rawUrl: string): {
  readonly rawPathname: string
  readonly searchParams: URLSearchParams
} {
  const qIndex = rawUrl.indexOf('?')
  const rawPathname = qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex)
  const rawQuery = qIndex === -1 ? '' : rawUrl.slice(qIndex + 1)
  return { rawPathname, searchParams: new URLSearchParams(rawQuery) }
}

function decodeRelativeSegments(rawTail: string): string {
  if (rawTail.length === 0) {
    throw new ViewerPathError('file path must not be empty', 400)
  }
  return rawTail.split('/').map(decodePathSegment).join('/')
}

function handleError(res: ServerResponse, err: unknown): void {
  if (err instanceof ViewerPathError || err instanceof HttpRouteError) {
    sendJson(res, err.statusCode, { error: err.message })
    return
  }
  if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
    sendJson(res, 404, { error: 'not found' })
    return
  }
  const message = err instanceof Error ? err.message : String(err)
  sendJson(res, 500, { error: message })
}

export interface ViewerRouteContext<THandles = Record<string, unknown>> {
  readonly stateDir: string
  readonly tree: FlowTree<THandles>
  readonly sessionManager?: LiveSessionManager<THandles>
  readonly traceRegistry: TraceRegistry
  readonly sseHub: SseHub
  readonly publicDir?: string
}

export function createViewerRequestHandler<THandles = Record<string, unknown>>(
  ctx: ViewerRouteContext<THandles>,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const publicDir = ctx.publicDir ?? VIEWER_PUBLIC_DIR

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const method = (req.method ?? 'GET').toUpperCase()
      const { rawPathname, searchParams } = splitRawUrl(req.url ?? '/')

      if (method === 'GET' && rawPathname === '/api/events') {
        ctx.sseHub.handleConnection(req, res)
        return
      }

      if (method === 'GET' && rawPathname === '/api/runs') {
        const runs = await listRuns(ctx.stateDir)
        const latestRunId =
          runs.find((item) => item.isLatest)?.runId ?? runs[0]?.runId ?? null
        sendJson(res, 200, { latestRunId, runs })
        return
      }

      if (method === 'GET' && rawPathname === '/api/runs/latest') {
        const run = await readLatestRunView(ctx.stateDir, ctx.tree)
        sendJson(res, 200, {
          run,
          sessions: ctx.sessionManager?.listSessions() ?? [],
        })
        return
      }

      if (
        await handleSessionRoutes({
          method,
          rawPathname,
          req,
          res,
          stateDir: ctx.stateDir,
          tree: ctx.tree,
          ...(ctx.sessionManager ? { sessionManager: ctx.sessionManager } : {}),
        })
      ) {
        return
      }

      if (rawPathname.startsWith('/api/runs/')) {
        const rest = rawPathname.slice('/api/runs/'.length)
        const slash = rest.indexOf('/')
        if (slash === -1 && method === 'GET') {
          const runId = decodePathSegment(rest)
          assertRouteId(assertRunId, runId)
          const run = await readRunView(ctx.stateDir, runId, ctx.tree)
          if (!run) {
            throw new HttpRouteError(`run not found: ${runId}`, 404)
          }
          sendJson(res, 200, { run })
          return
        }

        if (slash !== -1) {
          const runId = decodePathSegment(rest.slice(0, slash))
          assertRouteId(assertRunId, runId)
          const sub = rest.slice(slash + 1)

          if (method === 'GET' && sub.startsWith('artifacts/')) {
            const relPath = decodeRelativeSegments(
              sub.slice('artifacts/'.length),
            )
            const filePath = await resolveRunArtifactPath(
              ctx.stateDir,
              runId,
              relPath,
            )
            await serveStaticFile(res, filePath, method)
            return
          }

          const segments = sub.split('/')
          if (
            segments.length === 3 &&
            segments[0] === 'nodes' &&
            segments[1] !== undefined
          ) {
            const nodeId = decodePathSegment(segments[1])
            assertRouteId(assertNodeId, nodeId)
            const action = segments[2]

            if (method === 'GET' && action === 'a11y') {
              const captureSlug = searchParams.get('capture') ?? undefined
              const snapshot = await readNodeA11ySnapshot(
                ctx.stateDir,
                runId,
                nodeId,
                captureSlug,
              )
              if (snapshot === null) {
                throw new HttpRouteError('accessibility snapshot not found', 404)
              }
              sendJson(res, 200, { snapshot })
              return
            }

            if (method === 'POST' && action === 'trace') {
              const manifest = await readRunManifest(ctx.stateDir, runId)
              const node = manifest.nodes[nodeId]
              if (!node || !node.artifacts.trace) {
                throw new HttpRouteError('node trace not found', 404)
              }
              const tracePath = await resolveRunArtifactPath(
                ctx.stateDir,
                runId,
                node.artifacts.trace,
              )
              const handle = await ctx.traceRegistry.launch(tracePath)
              sendJson(res, 202, {
                ok: true,
                tracePath,
                ...(handle.pid !== undefined ? { pid: handle.pid } : {}),
              })
              return
            }
          }
        }
        throw new HttpRouteError('not found', 404)
      }

      if (rawPathname.startsWith('/api/')) {
        throw new HttpRouteError('not found', 404)
      }

      if (method !== 'GET' && method !== 'HEAD') {
        throw new HttpRouteError('method not allowed', 405)
      }

      const relAsset =
        rawPathname === '/'
          ? 'index.html'
          : decodeRelativeSegments(rawPathname.slice(1))
      const assetPath = await resolveSafeChildPath(publicDir, relAsset)
      await serveStaticFile(res, assetPath, method)
    } catch (err) {
      handleError(res, err)
    }
  }
}
