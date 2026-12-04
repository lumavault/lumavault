import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CinemaSourcesService,
  QualityPreset,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { getQualitySettings } from '#/data/cinema/quality-settings/get-quality-settings.js'
import { user } from '#/db/schemas/auth.js'
import { cinemaQualitySettings } from '#/db/schemas/cinema/quality.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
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

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let superAdmin: TestUser
let viewer: TestUser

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

const DEFAULTS = {
  whenReady: QualityPreset.QUALITY_PRESET_4K,
  waitForQuality: QualityPreset.QUALITY_PRESET_1080P,
  upgrade: QualityPreset.QUALITY_PRESET_4K,
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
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
})

beforeEach(async () => {
  await ctx.db.delete(cinemaQualitySettings)
})

describe('quality presets', () => {
  it('starts at the defaults', async () => {
    const { presets } = await sourcesClient(
      superAdmin.headers,
    ).getQualityPresets({})

    expect(presets).toMatchObject(DEFAULTS)
  })

  it('saves new presets and returns them', async () => {
    const client = sourcesClient(superAdmin.headers)
    const next = {
      ...DEFAULTS,
      whenReady: QualityPreset.QUALITY_PRESET_1080P,
      upgrade: QualityPreset.QUALITY_PRESET_4K_REMUX,
    }

    const { presets } = await client.setQualityPresets({ presets: next })

    expect(presets).toMatchObject(next)
    expect((await client.getQualityPresets({})).presets).toMatchObject(next)
    expect(await getQualitySettings(ctx.db)).toMatchObject({
      whenReadyPreset: '1080p',
      waitForQualityPreset: '1080p',
      upgradePreset: '4k_remux',
    })
  })

  it('refuses Play now, an unspecified preset, or no presets', async () => {
    const client = sourcesClient(superAdmin.headers)

    expect(
      await codeOf(
        client.setQualityPresets({
          presets: {
            ...DEFAULTS,
            waitForQuality: QualityPreset.QUALITY_PRESET_PLAY_NOW,
          },
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        client.setQualityPresets({
          presets: {
            ...DEFAULTS,
            upgrade: QualityPreset.QUALITY_PRESET_UNSPECIFIED,
          },
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(await codeOf(client.setQualityPresets({}))).toBe(
      Code.InvalidArgument,
    )
    expect((await client.getQualityPresets({})).presets).toMatchObject(DEFAULTS)
  })

  it('is restricted to Super-Admins', async () => {
    const client = sourcesClient(viewer.headers)

    expect(await codeOf(client.getQualityPresets({}))).toBe(
      Code.PermissionDenied,
    )
    expect(await codeOf(client.setQualityPresets({ presets: DEFAULTS }))).toBe(
      Code.PermissionDenied,
    )
    expect(await getQualitySettings(ctx.db)).toBeNull()
  })
})
