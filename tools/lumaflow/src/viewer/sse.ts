import type { IncomingMessage, ServerResponse } from 'node:http'

import type { LiveSessionSnapshot } from '#/replay/types'
import { SSE_KEEPALIVE_MS } from './constants'

export interface SseHub {
  handleConnection(req: IncomingMessage, res: ServerResponse): void
  broadcast(sessions: readonly LiveSessionSnapshot[]): void
  closeAll(): void
  clientCount(): number
}

export function createSseHub(options: {
  readonly getSessions: () => readonly LiveSessionSnapshot[]
  readonly subscribe: (
    listener: (sessions: LiveSessionSnapshot[]) => void,
  ) => () => void
  readonly keepaliveMs?: number
}): SseHub {
  const clients = new Set<ServerResponse>()
  let closed = false

  const safeWrite = (res: ServerResponse, chunk: string): boolean => {
    if (res.destroyed || res.writableEnded || !res.writable) {
      clients.delete(res)
      return false
    }
    try {
      res.write(chunk)
      return true
    } catch {
      clients.delete(res)
      try {
        res.end()
      } catch {
        // Ignore socket close failures on dead SSE connections.
      }
      return false
    }
  }

  const broadcast = (sessions: readonly LiveSessionSnapshot[]): void => {
    if (closed || clients.size === 0) return
    const frame = `event: sessions\ndata: ${JSON.stringify(sessions)}\n\n`
    for (const res of [...clients]) {
      safeWrite(res, frame)
    }
  }

  const unsubscribe = options.subscribe((sessions) => {
    broadcast(sessions)
  })

  const keepaliveMs = options.keepaliveMs ?? SSE_KEEPALIVE_MS
  const keepaliveTimer = setInterval(() => {
    if (closed || clients.size === 0) return
    for (const res of [...clients]) {
      safeWrite(res, ': keepalive\n\n')
    }
  }, keepaliveMs)
  keepaliveTimer.unref()

  return {
    handleConnection(req: IncomingMessage, res: ServerResponse): void {
      if (closed) {
        res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('viewer server is closing')
        return
      }

      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
        'x-content-type-options': 'nosniff',
      })

      clients.add(res)
      const cleanup = () => {
        clients.delete(res)
        req.off('close', cleanup)
        res.off('close', cleanup)
        res.off('error', cleanup)
      }
      req.on('close', cleanup)
      res.on('close', cleanup)
      res.on('error', cleanup)

      const initial = options.getSessions()
      safeWrite(res, `event: sessions\ndata: ${JSON.stringify(initial)}\n\n`)
    },

    broadcast,

    closeAll(): void {
      if (closed) return
      closed = true
      clearInterval(keepaliveTimer)
      unsubscribe()
      for (const res of [...clients]) {
        clients.delete(res)
        try {
          res.end()
        } catch {
          // Ignore already-closed sockets during shutdown.
        }
      }
    },

    clientCount(): number {
      return clients.size
    },
  }
}
