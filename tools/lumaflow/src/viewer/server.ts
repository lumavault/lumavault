import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'

import { DEFAULT_STATE_DIR_NAME } from '#/fork/constants'
import { createLiveSessionManager } from '#/replay/manager'
import type { LiveSessionManager } from '#/replay/types'
import { DEFAULT_VIEWER_HOST, DEFAULT_VIEWER_PORT } from './constants'
import { createViewerRequestHandler } from './routes'
import { createSseHub } from './sse'
import { createTraceRegistry } from './trace'
import type { ViewerServer, ViewerServerOptions } from './types'

function formatUrlHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}

function listenServer(
  server: Server,
  port: number,
  host: string,
): Promise<AddressInfo> {
  return new Promise<AddressInfo>((resolveListen, rejectListen) => {
    const onError = (err: Error) => {
      server.off('listening', onListening)
      rejectListen(err)
    }
    const onListening = () => {
      server.off('error', onError)
      const address = server.address()
      if (!address || typeof address === 'string') {
        rejectListen(new Error('unexpected HTTP server address'))
        return
      }
      resolveListen(address)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })
}

export async function startViewerServer<THandles = Record<string, unknown>>(
  options: ViewerServerOptions<THandles>,
): Promise<ViewerServer> {
  const stateDir = resolve(options.stateDir ?? DEFAULT_STATE_DIR_NAME)
  const host = options.host ?? DEFAULT_VIEWER_HOST
  const port = options.port ?? DEFAULT_VIEWER_PORT

  let sessionManager: LiveSessionManager<THandles> | undefined
  if (options.tree.stack) {
    const createManager =
      options.createLiveSessionManager ?? createLiveSessionManager
    sessionManager = await createManager({
      stack: options.tree.stack,
      stateDir,
      sweepOnStart: true,
      ...(options.browserAdapter
        ? { browserAdapter: options.browserAdapter }
        : {}),
    })
  }

  const traceRegistry = createTraceRegistry(options.traceLauncher)
  const sseHub = createSseHub({
    getSessions: () => sessionManager?.listSessions() ?? [],
    subscribe: (listener) =>
      sessionManager ? sessionManager.onChange(listener) : () => {},
    ...(options.sseKeepaliveMs !== undefined
      ? { keepaliveMs: options.sseKeepaliveMs }
      : {}),
  })

  const handler = createViewerRequestHandler({
    stateDir,
    tree: options.tree,
    ...(sessionManager ? { sessionManager } : {}),
    traceRegistry,
    sseHub,
    ...(options.publicDir ? { publicDir: options.publicDir } : {}),
  })

  const httpServer = createServer((req, res) => {
    void handler(req, res)
  })

  try {
    const address = await listenServer(httpServer, port, host)
    const boundHost = address.address || host
    const boundPort = address.port
    const url = `http://${formatUrlHost(boundHost)}:${boundPort}`

    let closePromise: Promise<void> | undefined
    const close = (): Promise<void> => {
      if (!closePromise) {
        closePromise = (async () => {
          const errors: unknown[] = []
          sseHub.closeAll()
          httpServer.closeAllConnections?.()
          await new Promise<void>((resolveClose) => {
            if (!httpServer.listening) {
              resolveClose()
              return
            }
            httpServer.close((err) => {
              if (err) errors.push(err)
              resolveClose()
            })
          })
          await traceRegistry.closeAll().catch((err) => errors.push(err))
          await sessionManager?.close().catch((err) => errors.push(err))
          if (errors.length === 1) throw errors[0]
          if (errors.length > 1) {
            throw new AggregateError(
              errors,
              'errors during viewer server shutdown',
            )
          }
        })()
      }
      return closePromise
    }

    return {
      host: boundHost,
      port: boundPort,
      url,
      stateDir,
      listSessions: () => sessionManager?.listSessions() ?? [],
      close,
    }
  } catch (err) {
    sseHub.closeAll()
    await traceRegistry.closeAll().catch(() => {})
    await sessionManager?.close().catch(() => {})
    throw err
  }
}
