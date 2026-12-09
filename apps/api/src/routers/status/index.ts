// Checks the NAS monitor polls to alert the admin: free disk space and downloader contact.
// The api subdomain is public, so both need the status token.
import { createHash, timingSafeEqual } from 'node:crypto'
import type { StorageGateway } from '#/lib/storage-gateway.js'
import { STATUS_DISK_PATH, STATUS_DOWNLOADER_PATH } from '#/routes.js'
import type { ApiModule } from '#/server/modules.js'
import {
  diskProblem,
  downloaderContact,
  type ContactClock,
} from '#/services/status/index.js'
import type { Context, Hono } from 'hono'

export interface StatusRouteOptions {
  token: string
  gateway: Pick<StorageGateway, 'getDiskUsage'>
  downloader: ContactClock
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function answer(c: Context, problem: string | null) {
  if (problem === null) {
    return c.json({ status: 'ok' })
  }
  return c.json({ status: 'unavailable', reason: problem }, 503)
}

/** Adds the status checks, each answering 200 when fine and 503 with a reason when not. */
export function mountStatusRoutes(app: Hono, options: StatusRouteOptions) {
  // Comparing digests keeps the check constant-time whatever length the caller sends.
  const expected = digest(options.token)
  const authorized = (c: Context) => {
    const given = /^Bearer (.+)$/.exec(c.req.header('authorization') ?? '')?.[1]
    return given !== undefined && timingSafeEqual(digest(given), expected)
  }

  app.get(STATUS_DISK_PATH, async (c) => {
    if (!authorized(c)) {
      return c.body(null, 401)
    }
    let problem: string | null
    try {
      problem = diskProblem(await options.gateway.getDiskUsage())
    } catch (err) {
      problem = `the Gateway did not report its disk: ${(err as Error).message}`
    }
    return answer(c, problem)
  })

  app.get(STATUS_DOWNLOADER_PATH, (c) => {
    if (!authorized(c)) {
      return c.body(null, 401)
    }
    return answer(c, options.downloader.problem())
  })
}

// Without a status token the checks stay off, so a deploy with no monitor exposes nothing.
export const module: ApiModule = {
  name: 'status',
  http(app, ctx) {
    if (ctx.config.statusToken) {
      mountStatusRoutes(app, {
        token: ctx.config.statusToken,
        gateway: ctx.gateway,
        downloader: downloaderContact,
      })
    }
  },
}
