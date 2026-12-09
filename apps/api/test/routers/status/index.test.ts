import { module, mountStatusRoutes } from '#/routers/status/index.js'
import { STATUS_DISK_PATH, STATUS_DOWNLOADER_PATH } from '#/routes.js'
import type { ModuleContext } from '#/server/modules.js'
import type { ContactClock } from '#/services/status/index.js'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'

const TOKEN = 'status-token'
const GB = 1_000_000_000n

function statusApp(
  options: {
    freeGb?: bigint
    gatewayDown?: boolean
    downloaderProblem?: string | null
  } = {},
) {
  const app = new Hono()
  const downloader: ContactClock = {
    record() {},
    problem: () => options.downloaderProblem ?? null,
  }
  mountStatusRoutes(app, {
    token: TOKEN,
    gateway: {
      async getDiskUsage() {
        if (options.gatewayDown) {
          throw new Error('connection refused')
        }
        return {
          totalBytes: 1000n * GB,
          freeBytes: (options.freeGb ?? 500n) * GB,
          lumavaultBytes: 0n,
          reserveBytes: 50n * GB,
          measuredAt: new Date(0),
        }
      },
    },
    downloader,
  })
  return app
}

function get(app: Hono, path: string, token: string | null = TOKEN) {
  const headers: Record<string, string> = token
    ? { authorization: `Bearer ${token}` }
    : {}
  return app.request(path, { headers })
}

describe('status routes', () => {
  it.each([STATUS_DISK_PATH, STATUS_DOWNLOADER_PATH])(
    'refuses %s without the right token',
    async (path) => {
      const app = statusApp()
      expect((await get(app, path, null)).status).toBe(401)
      expect((await get(app, path, 'wrong')).status).toBe(401)
    },
  )

  it('reports a healthy disk', async () => {
    const res = await get(statusApp(), STATUS_DISK_PATH)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok' })
  })

  it('reports a disk below the warning level', async () => {
    const res = await get(statusApp({ freeGb: 100n }), STATUS_DISK_PATH)
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('below the warning level'),
    })
  })

  it('reports a Gateway that cannot be asked', async () => {
    const res = await get(statusApp({ gatewayDown: true }), STATUS_DISK_PATH)
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({
      reason: 'the Gateway did not report its disk: connection refused',
    })
  })

  it('reports the downloader clock', async () => {
    const ok = await get(statusApp(), STATUS_DOWNLOADER_PATH)
    expect(ok.status).toBe(200)

    const down = await get(
      statusApp({
        downloaderProblem: 'no contact from the downloader for 20 minutes',
      }),
      STATUS_DOWNLOADER_PATH,
    )
    expect(down.status).toBe(503)
    expect(await down.json()).toEqual({
      status: 'unavailable',
      reason: 'no contact from the downloader for 20 minutes',
    })
  })
})

describe('status module', () => {
  function mounted(statusToken: string | undefined) {
    const app = new Hono()
    module.http?.(app, {
      config: { statusToken },
      gateway: {},
    } as unknown as ModuleContext)
    return app
  }

  it('serves nothing without a status token', async () => {
    const res = await get(mounted(undefined), STATUS_DOWNLOADER_PATH)
    expect(res.status).toBe(404)
  })

  it('serves the checks with a status token', async () => {
    const res = await get(mounted(TOKEN), STATUS_DOWNLOADER_PATH)
    expect(res.status).toBe(200)
  })
})
