import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CinemaSourcesService,
  type SourceTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { HOUSEHOLD_OWNER_ROLE } from '#/auth/constants.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import { getDownloadJobEvents } from '#/data/cinema/download-job-event/get-download-job-event.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { MAX_PLAYBACK_EVENTS_PER_VIEWER } from '#/routers/cinema-sources/constants.js'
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
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const MOVIE_TMDB_ID = 603

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let viewer: TestUser
let otherViewer: TestUser
let outsider: TestUser

const movieTarget = {
  target: { case: 'tmdbMovieId' as const, value: MOVIE_TMDB_ID },
} as SourceTarget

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

async function makeCinemaViewer(email: string): Promise<TestUser> {
  const account = await signUp(ctx, email)
  const org = await createOrganization(ctx.db, {
    name: `${email} household`,
    createdAt: new Date(),
  })
  await createMember(ctx.db, {
    organizationId: org.id,
    userId: account.id,
    role: HOUSEHOLD_OWNER_ROLE,
    createdAt: new Date(),
  })
  await createHousehold(ctx.db, {
    householdId: org.id,
    storageCapBytes: 10n * 2n ** 30n,
    enabledApps: ['cinema'],
    memberLimit: 5,
  })
  return account
}

async function insertJob(
  options: { mode?: 'when_ready' | 'asap'; serving?: boolean } = {},
): Promise<string> {
  const [row] = await ctx.db
    .insert(cinemaDownloadJobs)
    .values({
      tmdbMovieId: MOVIE_TMDB_ID,
      displayTitle: 'The Matrix',
      priority: 'high',
      mode: options.mode ?? 'asap',
      status: 'downloading',
      servingStartedAt: (options.serving ?? true) ? new Date() : null,
      servingFormat: (options.serving ?? true) ? 'file' : null,
    })
    .returning()
  return row!.id
}

function report(
  account: TestUser,
  body: {
    firstFrameMs?: number
    buffering?: {
      positionSeconds: number
      durationMs: number
      afterSeek?: boolean
    }[]
  },
) {
  return sourcesClient(account.headers).reportPlayNowPlayback({
    target: movieTarget,
    ...body,
  })
}

function spells(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    positionSeconds: i,
    durationMs: 500,
  }))
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
  app = createApp(ctx, await loadModules())
  viewer = await makeCinemaViewer('report-viewer@example.com')
  otherViewer = await makeCinemaViewer('report-other@example.com')
  outsider = await signUp(ctx, 'report-outsider@example.com')
}, 120_000)

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await ctx.db.delete(cinemaDownloadJobs)
})

describe('ReportPlayNowPlayback', () => {
  it('stores first frame and buffering spells tagged with the viewer', async () => {
    const jobId = await insertJob()
    await report(viewer, {
      firstFrameMs: 1840,
      buffering: [
        { positionSeconds: 12.5, durationMs: 900, afterSeek: true },
        { positionSeconds: 60, durationMs: 300 },
      ],
    })

    const events = await getDownloadJobEvents(ctx.db, jobId)
    expect(
      events.map(({ event }) => [event.kind, event.userId, event.details]),
    ).toEqual([
      ['first_frame', viewer.id, { firstFrameMs: 1840 }],
      [
        'buffering',
        viewer.id,
        { spell: { positionSeconds: 12.5, durationMs: 900, afterSeek: true } },
      ],
      [
        'buffering',
        viewer.id,
        { spell: { positionSeconds: 60, durationMs: 300 } },
      ],
    ])
  })

  it('stores up to the cap, then refuses and stores nothing', async () => {
    const jobId = await insertJob()
    const client = sourcesClient(viewer.headers)
    const fill = MAX_PLAYBACK_EVENTS_PER_VIEWER - 3
    await client.reportPlayNowPlayback({
      target: movieTarget,
      buffering: spells(fill),
    })
    // Five spells with three slots left: the first three fit.
    await report(viewer, { buffering: spells(5) })
    expect(await getDownloadJobEvents(ctx.db, jobId)).toHaveLength(
      MAX_PLAYBACK_EVENTS_PER_VIEWER,
    )

    expect(await codeOf(report(viewer, { firstFrameMs: 10 }))).toBe(
      Code.ResourceExhausted,
    )
    expect(await getDownloadJobEvents(ctx.db, jobId)).toHaveLength(
      MAX_PLAYBACK_EVENTS_PER_VIEWER,
    )

    // The cap is per viewer.
    await report(otherViewer, { firstFrameMs: 10 })
    expect(await getDownloadJobEvents(ctx.db, jobId)).toHaveLength(
      MAX_PLAYBACK_EVENTS_PER_VIEWER + 1,
    )
  })

  it('stores nothing for a job the viewer cannot watch', async () => {
    expect(await codeOf(report(viewer, { firstFrameMs: 10 }))).toBe(
      Code.NotFound,
    )

    const notServing = await insertJob({ serving: false })
    expect(await codeOf(report(viewer, { firstFrameMs: 10 }))).toBe(
      Code.NotFound,
    )
    await ctx.db.delete(cinemaDownloadJobs)

    const whenReady = await insertJob({ mode: 'when_ready' })
    expect(await codeOf(report(viewer, { firstFrameMs: 10 }))).toBe(
      Code.NotFound,
    )
    await ctx.db.delete(cinemaDownloadJobs)

    const serving = await insertJob()
    expect(await codeOf(report(outsider, { firstFrameMs: 10 }))).not.toBe('ok')

    for (const jobId of [notServing, whenReady, serving]) {
      expect(await getDownloadJobEvents(ctx.db, jobId)).toEqual([])
    }
  })

  it('counts a finished Play now job that served', async () => {
    const jobId = await insertJob()
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'ready', updatedAt: new Date(0) })
    await report(viewer, { firstFrameMs: 10 })
    expect(await getDownloadJobEvents(ctx.db, jobId)).toHaveLength(1)
  })
})
