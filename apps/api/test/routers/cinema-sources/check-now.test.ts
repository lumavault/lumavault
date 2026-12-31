import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { HOUSEHOLD_OWNER_ROLE, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import {
  CHECK_NOW_COOLDOWN_MS,
  CHECK_NOW_RECHECK_MS,
  DAY_MS,
} from '#/data/cinema/download-job/constants.js'
import { createSource } from '#/data/cinema/source/create-source.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import type { AddonClient } from '#/lib/addons/index.js'
import { createTmdbClient } from '#/lib/tmdb/index.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { chooseCandidatesForQueuedJobs } from '#/workers/cinema-sources-jobs/index.js'
import {
  createTestContext,
  signUp,
  type TestUser,
} from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

type JobInsert = typeof cinemaDownloadJobs.$inferInsert

const SERIES_TMDB_ID = 1396
const MINUTE_MS = 60_000

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let owner: TestUser
let otherFollower: TestUser
let stranger: TestUser
let admin: TestUser

// Runs while the add-on is asked, to press Check now in the middle of a pass.
let onAsk: (() => Promise<void>) | null

// Finds no copy of anything.
const emptyAddons: AddonClient = {
  async getManifest() {
    throw new Error('not used')
  },
  async getStreams() {
    await onAsk?.()
    return []
  },
  async getSeriesEpisodes() {
    return []
  },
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

async function press(account: TestUser): Promise<Code | 'ok'> {
  try {
    await sourcesClient(account.headers).checkDownloadJobNow({
      target: {
        target: {
          case: 'episode',
          value: {
            tmdbSeriesId: SERIES_TMDB_ID,
            seasonNumber: 1,
            episodeNumber: 1,
          },
        },
      },
    })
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

// An episode job at the Looking for release step: out for 5 days, 7 passes without a copy, and
// next due in 2 hours.
function lookingJob(changes: Partial<JobInsert> = {}): JobInsert {
  return {
    tmdbSeriesId: SERIES_TMDB_ID,
    seasonNumber: 1,
    episodeNumber: 1,
    displayTitle: 'Pilot',
    priority: 'low',
    mode: 'when_ready',
    releaseAt: new Date(Date.now() - 5 * DAY_MS),
    rankFailures: 7,
    nextRankAt: new Date(Date.now() + 120 * MINUTE_MS),
    ...changes,
  }
}

async function insertJob(changes: Partial<JobInsert> = {}): Promise<string> {
  const [row] = await ctx.db
    .insert(cinemaDownloadJobs)
    .values(lookingJob(changes))
    .returning()
  await ctx.db.insert(cinemaRequests).values(
    [owner, otherFollower].map((account) => ({
      userId: account.id,
      jobId: row!.id,
      priority: 'low' as const,
      mode: 'when_ready' as const,
    })),
  )
  return row!.id
}

async function readJob(id: string) {
  const [row] = await ctx.db
    .select()
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.id, id))
  return row!
}

beforeAll(async () => {
  database = await createTestDatabase()
  const tmdb = {
    ...createTmdbClient({ apiKey: 'unused' }),
    async getSeriesImdbId() {
      return 'tt0903747'
    },
    async getSeries() {
      return {
        tmdbId: SERIES_TMDB_ID,
        title: 'Breaking Bad',
        overview: '',
        firstAirYear: 2008,
        status: null,
        nextEpisodeToAir: null,
        posterPath: null,
        backdropPath: null,
        originalLanguage: null,
        seasons: [],
      }
    },
    async getSeriesOriginalLanguage() {
      return 'en'
    },
  }
  ctx = createTestContext(database, { tmdb, addons: emptyAddons })
  app = createApp(ctx, await loadModules())
  owner = await makeCinemaViewer('check-owner@example.com')
  otherFollower = await makeCinemaViewer('check-follower@example.com')
  stranger = await makeCinemaViewer('check-stranger@example.com')
  admin = await signUp(ctx, 'check-admin@example.com')
  await ctx.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, admin.id))
  await createSource(ctx.db, {
    manifestUrl: 'https://alpha.example/manifest.json',
    name: 'Alpha',
  })
}, 120_000)

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  onAsk = null
  await ctx.db.delete(cinemaDownloadJobs)
})

describe('CheckDownloadJobNow', () => {
  it('checks on the next worker pass, then again 30 minutes after the press', async () => {
    const id = await insertJob()
    expect(await press(owner)).toBe('ok')
    const pressed = await readJob(id)
    const pressedAt = pressed.checkNowPressedAt!
    expect(pressed.nextRankAt).toEqual(pressedAt)
    expect(pressed.lastCheckedAt).toBeNull()

    const passAt = new Date(pressedAt.getTime() + 20_000)
    await chooseCandidatesForQueuedJobs(ctx, { now: () => passAt })
    const checked = await readJob(id)
    expect(checked.lastCheckedAt).toEqual(passAt)
    expect(checked.nextRankAt!.getTime()).toBe(
      pressedAt.getTime() + CHECK_NOW_RECHECK_MS,
    )
    // The extra check adds no step to the backoff.
    expect(checked.rankFailures).toBe(7)

    // The check after that is back on the job's own schedule.
    const nextPassAt = checked.nextRankAt!
    await chooseCandidatesForQueuedJobs(ctx, { now: () => nextPassAt })
    const later = await readJob(id)
    expect(later.rankFailures).toBe(8)
    expect(later.nextRankAt!.getTime()).toBeGreaterThan(
      nextPassAt.getTime() + 60 * MINUTE_MS,
    )
  })

  it('checks a pressed job ahead of a full batch of due jobs', async () => {
    await ctx.db.insert(cinemaDownloadJobs).values(
      Array.from({ length: 5 }, (_, i) =>
        lookingJob({
          episodeNumber: i + 2,
          priority: 'high',
          nextRankAt: null,
        }),
      ),
    )
    const id = await insertJob()
    expect(await press(owner)).toBe('ok')
    await chooseCandidatesForQueuedJobs(ctx, { batchSize: 1 })
    expect((await readJob(id)).lastCheckedAt).not.toBeNull()
  })

  it('checks again for a press made while a scheduled check was running', async () => {
    const id = await insertJob({ nextRankAt: null })
    onAsk = async () => {
      onAsk = null
      expect(await press(owner)).toBe('ok')
    }
    await chooseCandidatesForQueuedJobs(ctx)
    const pressed = await readJob(id)
    expect(pressed.nextRankAt).toEqual(pressed.checkNowPressedAt)
    // The scheduled check adds its step to the backoff as usual.
    expect(pressed.rankFailures).toBe(8)

    await chooseCandidatesForQueuedJobs(ctx)
    const answered = await readJob(id)
    expect(answered.rankFailures).toBe(8)
    expect(answered.nextRankAt!.getTime()).toBe(
      pressed.checkNowPressedAt!.getTime() + CHECK_NOW_RECHECK_MS,
    )
  })

  it('refuses a viewer with no request on the job, and lets a Super-Admin press', async () => {
    const id = await insertJob()
    expect(await press(stranger)).toBe(Code.PermissionDenied)
    expect((await readJob(id)).checkNowPressedAt).toBeNull()
    expect(await press(admin)).toBe('ok')
  })

  it("refuses a request on the title's earlier job", async () => {
    const [old] = await ctx.db
      .insert(cinemaDownloadJobs)
      .values(
        lookingJob({
          status: 'unavailable',
          createdAt: new Date(Date.now() - DAY_MS),
        }),
      )
      .returning()
    await ctx.db.insert(cinemaRequests).values({
      userId: stranger.id,
      jobId: old!.id,
      priority: 'low',
      mode: 'when_ready',
    })
    await insertJob()
    expect(await press(stranger)).toBe(Code.PermissionDenied)
  })

  it('refuses a second press within 5 minutes, whoever makes it', async () => {
    const id = await insertJob()
    expect(await press(owner)).toBe('ok')
    for (const account of [owner, otherFollower, admin]) {
      expect(await press(account)).toBe(Code.ResourceExhausted)
    }
    await ctx.db.update(cinemaDownloadJobs).set({
      checkNowPressedAt: new Date(Date.now() - CHECK_NOW_COOLDOWN_MS),
    })
    expect(await press(otherFollower)).toBe('ok')
    expect((await readJob(id)).nextRankAt!.getTime()).toBeGreaterThan(
      Date.now() - MINUTE_MS,
    )
  })

  it('lets only one of two presses at once through', async () => {
    await insertJob()
    const codes = await Promise.all([press(owner), press(otherFollower)])
    expect(codes).toContain('ok')
    expect(codes).toContain(Code.ResourceExhausted)
  })

  it('does not count a scheduled check toward the limit', async () => {
    await insertJob({ lastCheckedAt: new Date() })
    expect(await press(owner)).toBe('ok')
  })

  it.each<[string, Partial<JobInsert>]>([
    ['before its release', { releaseAt: new Date(Date.now() + DAY_MS) }],
    ['past its 14 days', { releaseAt: new Date(Date.now() - 15 * DAY_MS) }],
    ['downloading', { status: 'downloading' }],
    ['asked for as Play now', { mode: 'asap' }],
    [
      'held for storage',
      { waitReason: 'low_storage', waitingSince: new Date() },
    ],
  ])('refuses a job %s', async (_name, changes) => {
    const id = await insertJob(changes)
    expect(await press(owner)).toBe(Code.FailedPrecondition)
    expect((await readJob(id)).checkNowPressedAt).toBeNull()
  })

  it('finds nothing to check when the title has no active job', async () => {
    expect(await press(admin)).toBe(Code.NotFound)
    await insertJob({ status: 'cancelled' })
    expect(await press(owner)).toBe(Code.NotFound)
  })
})
