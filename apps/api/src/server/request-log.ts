import { randomUUID } from 'node:crypto'
import type { BlockList } from 'node:net'
import { REQUEST_ID_HEADER, REQUEST_ID_MAX_LENGTH } from '#/constants.js'
import {
  adoptRequestId,
  currentRequestId,
  log,
  runInRequestScope,
} from '#/lib/logger.js'
import type { MiddlewareHandler } from 'hono'

import { peerIsTrusted } from './request.js'

const REQUEST_ID_PATTERN = new RegExp(
  `^[A-Za-z0-9_-]{1,${REQUEST_ID_MAX_LENGTH}}$`,
)

/** The header's request id when it is safe to write to a log, else undefined. */
export function parseRequestId(
  value: string | null | undefined,
): string | undefined {
  return value && REQUEST_ID_PATTERN.test(value) ? value : undefined
}

/**
 * Gives each request an id, runs the rest of the app inside its log scope, echoes the id in the
 * response, and writes one debug line when it ends. An incoming id is kept only from a trusted
 * proxy, since anyone else could pick one that collides with another request's lines.
 */
export function requestLog(trusted: BlockList): MiddlewareHandler {
  return async (c, next) => {
    const start = performance.now()
    const incoming = peerIsTrusted(c, trusted)
      ? parseRequestId(c.req.header(REQUEST_ID_HEADER))
      : undefined
    await runInRequestScope(incoming ?? randomUUID(), async () => {
      await next()
      c.header(REQUEST_ID_HEADER, currentRequestId())
      log().debug(
        {
          method: c.req.method,
          path: c.req.path,
          status: c.res.status,
          duration_ms: Math.round(performance.now() - start),
        },
        'request',
      )
    })
  }
}

/**
 * Takes the downloader's own id for the rest of the request, once its API key is checked, so
 * its log lines and the API's match.
 */
export function adoptDownloaderRequestId(headers: Headers): void {
  const id = parseRequestId(headers.get(REQUEST_ID_HEADER))
  if (id) {
    adoptRequestId(id)
  }
}
