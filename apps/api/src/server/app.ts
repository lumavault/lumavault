import {
  createConnectRouter,
  createContextValues,
  type ConnectRouter,
} from '@connectrpc/connect'
import {
  universalServerRequestFromFetch,
  universalServerResponseToFetch,
  type UniversalHandler,
} from '@connectrpc/connect/protocol'
import {
  CORS_ALLOW_HEADERS,
  CORS_ALLOW_METHODS,
  CORS_EXPOSE_HEADERS,
  OLDEST_APP_VERSION,
  READY_DB_TIMEOUT_MS,
  RPC_READ_MAX_BYTES,
} from '#/constants.js'
import { pingDatabase } from '#/db/index.js'
import { log } from '#/lib/logger.js'
import {
  AUTH_BASE_PATH,
  HEALTH_PATH,
  READY_PATH,
  RPC_PREFIX,
} from '#/routes.js'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'

import { limitApiKeys } from './context.js'
import type { ApiModule, ModuleContext } from './modules.js'
import { requestLog } from './request-log.js'
import { clientIp, clientIpKey, requestKey } from './request.js'
import { hideUnexpectedErrors } from './rpc-errors.js'

/** Builds the HTTP app: health and readiness checks, module routes, Better Auth, and Connect RPCs. */
export function createApp(ctx: ModuleContext, modules: ApiModule[]): Hono {
  const allowed = new Set(ctx.config.webOrigins)
  const app = new Hono()

  // First, so every later line, refusals included, carries the request id.
  app.use('*', requestLog(ctx.config.trustProxy))
  // Hono's default handler prints errors from plain routes with console.error, outside the JSON
  // log. This runs inside the request scope, so the line carries the request id.
  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return err.getResponse()
    }
    log().error(
      { err, method: c.req.method, path: c.req.path },
      'request failed',
    )
    return c.text('Internal Server Error', 500)
  })

  // Browsers always send Origin on cross-site requests. Refusing unlisted ones stops other
  // sites from using a visitor's cookies, even on GET calls that skip CORS preflight.
  app.use('*', async (c, next) => {
    const origin = c.req.header('origin')
    if (origin && !allowed.has(origin)) {
      return c.json({ error: 'origin not allowed' }, 403)
    }
    return next()
  })

  app.use(
    '*',
    cors({
      origin: (origin) => (allowed.has(origin) ? origin : null),
      credentials: true,
      allowMethods: CORS_ALLOW_METHODS,
      allowHeaders: CORS_ALLOW_HEADERS,
      exposeHeaders: CORS_EXPOSE_HEADERS,
    }),
  )

  app.get(HEALTH_PATH, (c) =>
    c.json({ status: 'ok', oldestAppVersion: OLDEST_APP_VERSION }),
  )
  // The failure reason goes only to the log, since this path is public.
  app.get(READY_PATH, async (c) => {
    try {
      await pingDatabase(ctx.db, READY_DB_TIMEOUT_MS)
    } catch (err) {
      log().warn({ err }, 'not ready')
      return c.json({ status: 'unavailable' }, 503)
    }
    return c.json({ status: 'ok' })
  })

  for (const m of modules) {
    m.http?.(app, ctx)
  }

  app.on(['GET', 'POST'], `${AUTH_BASE_PATH}/*`, (c) =>
    ctx.auth.handler(c.req.raw),
  )

  const rpc = rpcHandlers(ctx, modules)
  app.on(['GET', 'POST'], `${RPC_PREFIX}/*`, async (c) => {
    const handler = rpc.get(c.req.path.slice(RPC_PREFIX.length))
    if (!handler || !handler.allowedMethods.includes(c.req.method)) {
      return c.json({ code: 'unimplemented', message: 'no such method' }, 404)
    }
    const req = universalServerRequestFromFetch(c.req.raw, {})
    req.contextValues = createContextValues()
      .set(requestKey, c.req.raw)
      .set(clientIpKey, clientIp(c, ctx.config.trustProxy))
    return universalServerResponseToFetch(await handler(req))
  })

  return app
}

function rpcHandlers(
  ctx: ModuleContext,
  modules: ApiModule[],
): Map<string, UniversalHandler> {
  const router: ConnectRouter = createConnectRouter({
    readMaxBytes: RPC_READ_MAX_BYTES,
    interceptors: [hideUnexpectedErrors, limitApiKeys(ctx)],
  })
  for (const m of modules) {
    m.rpc?.(router, ctx)
  }
  const byPath = new Map<string, UniversalHandler>()
  for (const handler of router.handlers) {
    if (byPath.has(handler.requestPath)) {
      throw new Error(
        `${handler.requestPath} is registered by two router files`,
      )
    }
    byPath.set(handler.requestPath, handler)
  }
  return byPath
}
