import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { user } from '#/db/schemas/auth.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import { cinemaTitleAvailability } from '#/db/schemas/cinema/title-availability.js'
import { createAddonClient } from '#/lib/addons/index.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { auditDuring } from '#test/support/audit.js'
import {
  createTestContext,
  signUp,
  type TestUser,
} from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const MANIFEST = {
  id: 'org.example.fake',
  name: 'Fake Add-on',
  version: '1.0.0',
  description: 'Streams for tests',
  types: ['movie', 'series'],
  resources: ['stream'],
  idPrefixes: ['tt'],
}

type FakeHandler = (path: string, res: ServerResponse) => void

let addonServer: Server
let addonOrigin: string
let handler: FakeHandler

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let superAdmin: TestUser
let viewer: TestUser

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function serveManifest(manifest: unknown = MANIFEST): FakeHandler {
  return (path, res) => {
    if (path.endsWith('/manifest.json')) {
      sendJson(res, 200, manifest)
    } else {
      sendJson(res, 404, {})
    }
  }
}

function sourcesClient(headers: Headers): Client<typeof CinemaSourcesService> {
  return createClient(
    CinemaSourcesService,
    createConnectTransport({
      baseUrl: `http://api.test${RPC_PREFIX}`,
      fetch: async (input, init) => app.request(new Request(input, init)),
      interceptors: [
        (next) => (req) => {
          headers.forEach((value, key) => req.header.set(key, value))
          return next(req)
        },
      ],
    }),
  )
}

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
}

beforeAll(async () => {
  addonServer = createServer((req, res) => handler(req.url ?? '/', res))
  await new Promise<void>((resolve) =>
    addonServer.listen(0, '127.0.0.1', resolve),
  )
  addonOrigin = `http://127.0.0.1:${(addonServer.address() as AddressInfo).port}`

  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database, {
    addons: createAddonClient({ allowList: ['127.0.0.1'], maxRetries: 0 }),
  })
  app = createApp(ctx, await loadModules())

  superAdmin = await signUp(ctx, 'super@example.com')
  viewer = await signUp(ctx, 'viewer@example.com')
  await database.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, superAdmin.id))
})

afterAll(async () => {
  await database?.drop()
  await new Promise((resolve) => addonServer?.close(resolve))
})

beforeEach(async () => {
  handler = serveManifest()
  await database.db.delete(cinemaSources)
})

describe('source management', () => {
  it('adds, disables, and removes a source', async () => {
    const client = sourcesClient(superAdmin.headers)
    const manifestUrl = `${addonOrigin}/fake/manifest.json`

    const { source } = await client.addSource({ manifestUrl })
    expect(source).toMatchObject({
      manifestUrl,
      name: 'Fake Add-on',
      enabled: true,
      lastError: '',
    })
    expect(source?.lastCheckedAt).toBeUndefined()
    expect(source?.createdAt).toBeDefined()

    const disabled = await client.setSourceEnabled({
      sourceId: source!.id,
      enabled: false,
    })
    expect(disabled.source?.enabled).toBe(false)

    const listed = await client.listSources({})
    expect(listed.sources.map((s) => [s.id, s.enabled])).toEqual([
      [source!.id, false],
    ])

    await client.removeSource({ sourceId: source!.id })
    expect((await client.listSources({})).sources).toEqual([])
    // Removing an already-removed source succeeds.
    await client.removeSource({ sourceId: source!.id })
  })

  it('lists sources oldest first', async () => {
    const client = sourcesClient(superAdmin.headers)
    const first = await client.addSource({
      manifestUrl: `${addonOrigin}/a/manifest.json`,
    })
    const second = await client.addSource({
      manifestUrl: `${addonOrigin}/b/manifest.json`,
    })
    const { sources } = await client.listSources({})
    expect(sources.map((s) => s.id)).toEqual([
      first.source!.id,
      second.source!.id,
    ])
  })

  it('rejects a link that is already added', async () => {
    const client = sourcesClient(superAdmin.headers)
    const manifestUrl = `${addonOrigin}/fake/manifest.json`
    await client.addSource({ manifestUrl })
    expect(await codeOf(client.addSource({ manifestUrl }))).toBe(
      Code.AlreadyExists,
    )
  })

  it('rejects a bad manifest and saves nothing', async () => {
    const client = sourcesClient(superAdmin.headers)
    handler = serveManifest({ id: 'x', name: 'No streams', resources: [] })
    const err = await client
      .addSource({ manifestUrl: `${addonOrigin}/bad/manifest.json` })
      .catch((e: unknown) => ConnectError.from(e))
    expect(err).toBeInstanceOf(ConnectError)
    expect((err as ConnectError).code).toBe(Code.InvalidArgument)
    expect((await client.listSources({})).sources).toEqual([])
  })

  it('rejects a link that does not end in manifest.json', async () => {
    const client = sourcesClient(superAdmin.headers)
    expect(
      await codeOf(client.addSource({ manifestUrl: `${addonOrigin}/nope` })),
    ).toBe(Code.InvalidArgument)
  })

  it('rejects a private address that is not allow-listed', async () => {
    const client = sourcesClient(superAdmin.headers)
    expect(
      await codeOf(
        client.addSource({ manifestUrl: 'http://10.0.0.1/manifest.json' }),
      ),
    ).toBe(Code.InvalidArgument)
  })

  it('reports an unreachable add-on as Unavailable and saves nothing', async () => {
    const client = sourcesClient(superAdmin.headers)
    handler = (_path, res) => sendJson(res, 503, {})
    expect(
      await codeOf(
        client.addSource({ manifestUrl: `${addonOrigin}/down/manifest.json` }),
      ),
    ).toBe(Code.Unavailable)
    expect((await client.listSources({})).sources).toEqual([])
  })

  it('validates inputs', async () => {
    const client = sourcesClient(superAdmin.headers)
    expect(await codeOf(client.addSource({ manifestUrl: '  ' }))).toBe(
      Code.InvalidArgument,
    )
    expect(
      await codeOf(
        client.setSourceEnabled({ sourceId: 'nope', enabled: true }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        client.setSourceEnabled({
          sourceId: '00000000-0000-4000-8000-000000000000',
          enabled: true,
        }),
      ),
    ).toBe(Code.NotFound)
  })

  it('denies a viewer every management RPC', async () => {
    const client = sourcesClient(viewer.headers)
    const sourceId = '00000000-0000-4000-8000-000000000000'
    const calls = [
      () =>
        client.addSource({ manifestUrl: `${addonOrigin}/fake/manifest.json` }),
      () => client.listSources({}),
      () => client.setSourceEnabled({ sourceId, enabled: false }),
      () => client.removeSource({ sourceId }),
    ]
    for (const call of calls) {
      expect(await codeOf(call())).toBe(Code.PermissionDenied)
    }
  })
})

describe('title availability on source changes', () => {
  const FAR = new Date('2100-01-01T00:00:00Z')

  // Stores one yes and one no title, both due far ahead.
  async function resetAnswers() {
    await database.db.delete(cinemaTitleAvailability)
    await database.db.insert(cinemaTitleAvailability).values([
      { kind: 'movie', tmdbId: 1, answer: 'yes', dueAt: FAR },
      { kind: 'movie', tmdbId: 2, answer: 'no', dueAt: FAR },
    ])
  }

  // Which answers are due by now; answers themselves never change here.
  async function dueAnswers(): Promise<string[]> {
    const rows = await database.db.select().from(cinemaTitleAvailability)
    expect(rows.map((r) => r.answer).sort()).toEqual(['no', 'yes'])
    return rows
      .filter((r) => r.dueAt.getTime() <= Date.now())
      .map((r) => r.answer)
  }

  it('makes every no due on add and enable, and every yes due on disable and remove', async () => {
    const client = sourcesClient(superAdmin.headers)
    await resetAnswers()
    const { source } = await client.addSource({
      manifestUrl: `${addonOrigin}/fake/manifest.json`,
    })
    expect(await dueAnswers()).toEqual(['no'])

    await resetAnswers()
    await client.setSourceEnabled({ sourceId: source!.id, enabled: false })
    expect(await dueAnswers()).toEqual(['yes'])

    await resetAnswers()
    await client.setSourceEnabled({ sourceId: source!.id, enabled: true })
    expect(await dueAnswers()).toEqual(['no'])

    await resetAnswers()
    await client.removeSource({ sourceId: source!.id })
    expect(await dueAnswers()).toEqual(['yes'])
  })
})

describe('audit trail', () => {
  it('audits adding, disabling, and removing a source, and not refusals', async () => {
    const client = sourcesClient(superAdmin.headers)
    const manifestUrl = `${addonOrigin}/audit/manifest.json`
    let sourceId = ''

    const added = await auditDuring(ctx.db, 'cinema.source_add', async () => {
      sourceId = (await client.addSource({ manifestUrl })).source!.id
      expect(await codeOf(client.addSource({ manifestUrl }))).toBe(
        Code.AlreadyExists,
      )
    })
    expect(added).toEqual([
      expect.objectContaining({
        actorUserId: superAdmin.id,
        targetType: 'source',
        targetId: sourceId,
        after: { manifestUrl, name: 'Fake Add-on' },
      }),
    ])

    const toggled = await auditDuring(
      ctx.db,
      'cinema.source_enable',
      async () => {
        await client.setSourceEnabled({ sourceId, enabled: false })
        expect(
          await codeOf(
            client.setSourceEnabled({
              sourceId: '00000000-0000-4000-8000-000000000000',
              enabled: true,
            }),
          ),
        ).toBe(Code.NotFound)
      },
    )
    expect(toggled).toEqual([
      expect.objectContaining({
        targetId: sourceId,
        after: { enabled: false },
      }),
    ])

    const removed = await auditDuring(
      ctx.db,
      'cinema.source_remove',
      async () => {
        await client.removeSource({ sourceId })
        // Already gone, so nothing is removed or audited.
        await client.removeSource({ sourceId })
      },
    )
    expect(removed).toEqual([
      expect.objectContaining({
        targetId: sourceId,
        before: { manifestUrl, name: 'Fake Add-on' },
      }),
    ])
  })
})
