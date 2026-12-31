import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CandidateDropReason,
  CandidateOutcome,
  CinemaSourcesService,
  DownloadJobKind,
  DownloadJobStatus,
  DownloadStep,
  FileChoiceReason,
  QualityPreset,
  RedownloadReason,
  RequestMode,
  RequestPriority,
  SourceTransport,
  type LiveDownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import { user } from '#/db/schemas/auth.js'
import { cinemaSkippedEpisodes } from '#/db/schemas/cinema/auto-queue.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import {
  loadModules,
  type ApiModule,
  type ModuleContext,
} from '#/server/modules.js'
import { liveDownloadStats } from '#/services/cinema-sources/index.js'
import {
  createTestContext,
  signUp,
  type TestUser,
} from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let admin: TestUser
let viewer: TestUser
let modules: ApiModule[]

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

async function queueJob(): Promise<string> {
  const [row] = await ctx.db
    .insert(cinemaDownloadJobs)
    .values({
      tmdbMovieId: 603,
      displayTitle: 'The Matrix',
      priority: 'high',
      mode: 'asap',
      downloaderStep: 'downloading',
    })
    .returning()
  return row!.id
}

function episodeJob(episodeNumber: number, kind: 'request' | 'upgrade') {
  return {
    tmdbSeriesId: 1396,
    seasonNumber: 1,
    episodeNumber,
    displayTitle: `Breaking Bad S01E0${episodeNumber}`,
    kind,
    priority: 'high' as const,
    mode: 'when_ready' as const,
  }
}

beforeAll(async () => {
  database = await createTestDatabase()
  ctx = createTestContext(database)
  modules = await loadModules()
  app = createApp(ctx, modules)
  admin = await signUp(ctx, 'jobs-admin@example.com')
  await ctx.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, admin.id))
  viewer = await signUp(ctx, 'jobs-viewer@example.com')
}, 120_000)

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaSkippedEpisodes)
})

describe('GetDownloadJobEvents', () => {
  it('returns every event oldest first with typed details and the account name', async () => {
    const jobId = await queueJob()
    await createDownloadJobEvents(ctx.db, [
      {
        jobId,
        kind: 'requested',
        details: {
          mode: RequestMode.ASAP,
          priority: RequestPriority.HIGH,
        },
        userId: viewer.id,
      },
      {
        jobId,
        kind: 'ranked',
        details: {
          mode: RequestMode.ASAP,
          candidates: [
            {
              candidate: {
                sourceName: 'Test Source',
                streamTitle: 'Kept',
                transport: SourceTransport.BITTORRENT,
                sizeBytes: 5_000_000_000n,
              },
              verdict: { outcome: CandidateOutcome.KEPT, rank: 0 },
            },
            {
              candidate: { sourceName: 'Test Source', streamTitle: 'Cam' },
              verdict: {
                outcome: CandidateOutcome.DROPPED,
                dropReason: CandidateDropReason.RELEASE_TYPE,
              },
            },
          ],
        },
      },
      {
        jobId,
        kind: 'race_finished',
        details: {
          winnerIndex: 1,
          racers: [
            { candidateIndex: 0, downloadedBytes: 10n, error: 'no peers' },
            {
              candidateIndex: 1,
              downloadedBytes: 900n,
              firstByteMs: 1200,
              bytesPerSecond: 300n,
            },
          ],
        },
      },
      {
        jobId,
        kind: 'file_chosen',
        details: {
          choice: {
            candidateIndex: 0,
            files: [
              { index: 0, path: 'sample.mkv', sizeBytes: 10n },
              { index: 1, path: 'movie.mkv', sizeBytes: 900n },
            ],
            chosenIndex: 1,
            reason: FileChoiceReason.LARGEST_VIDEO,
          },
        },
      },
      {
        jobId,
        kind: 'first_frame',
        details: { firstFrameMs: 4200 },
        userId: viewer.id,
      },
    ])

    const { events } = await sourcesClient(admin.headers).getDownloadJobEvents({
      jobId,
    })
    expect(events.map((e) => e.details.case)).toEqual([
      'requested',
      'ranked',
      'raceFinished',
      'fileChosen',
      'firstFrame',
    ])
    expect(events[0]).toMatchObject({
      userId: viewer.id,
      userName: 'jobs-viewer',
      details: { value: { mode: RequestMode.ASAP } },
    })
    expect(events[1]?.userId).toBe('')
    expect(events[1]?.details).toMatchObject({
      value: {
        candidates: [
          {
            candidate: { streamTitle: 'Kept', sizeBytes: 5_000_000_000n },
            verdict: { outcome: CandidateOutcome.KEPT, rank: 0 },
          },
          {
            verdict: {
              outcome: CandidateOutcome.DROPPED,
              dropReason: CandidateDropReason.RELEASE_TYPE,
            },
          },
        ],
      },
    })
    expect(events[2]?.details).toMatchObject({
      value: {
        winnerIndex: 1,
        racers: [{ error: 'no peers' }, { firstByteMs: 1200 }],
      },
    })
    expect(events[3]?.details).toMatchObject({
      value: { choice: { chosenIndex: 1, files: [{}, { path: 'movie.mkv' }] } },
    })
    expect(events[4]?.details).toMatchObject({ value: { firstFrameMs: 4200 } })
    expect(events[4]?.occurredAt).toBeDefined()
  })

  it('fails with NotFound for an unknown job and InvalidArgument for a bad ID', async () => {
    const client = sourcesClient(admin.headers)
    expect(
      await codeOf(
        client.getDownloadJobEvents({
          jobId: '00000000-0000-4000-8000-000000000000',
        }),
      ),
    ).toBe(Code.NotFound)
    expect(await codeOf(client.getDownloadJobEvents({ jobId: 'nope' }))).toBe(
      Code.InvalidArgument,
    )
  })

  it('is refused for anyone but a Super-Admin', async () => {
    const jobId = await queueJob()
    expect(
      await codeOf(
        sourcesClient(viewer.headers).getDownloadJobEvents({ jobId }),
      ),
    ).toBe(Code.PermissionDenied)
    expect(
      await codeOf(
        sourcesClient(new Headers()).getDownloadJobEvents({ jobId }),
      ),
    ).toBe(Code.Unauthenticated)
  })
})

describe('CancelDownloadJob', () => {
  it('skips an episode for every viewer only when it cancels a request', async () => {
    const rows = await ctx.db
      .insert(cinemaDownloadJobs)
      .values([
        episodeJob(1, 'request'),
        episodeJob(2, 'upgrade'),
        { ...episodeJob(3, 'request'), status: 'unavailable' },
      ])
      .returning()
    const ids = [...rows.map((r) => r.id), await queueJob()]
    for (const jobId of ids) {
      await codeOf(sourcesClient(admin.headers).cancelDownloadJob({ jobId }))
    }
    expect(await ctx.db.select().from(cinemaSkippedEpisodes)).toMatchObject([
      { userId: null, tmdbSeriesId: 1396, seasonNumber: 1, episodeNumber: 1 },
    ])
  })
})

describe('ListDownloadJobs', () => {
  it('includes the step the downloader last reported', async () => {
    await queueJob()
    const { jobs } = await sourcesClient(admin.headers).listDownloadJobs({})
    expect(jobs[0]?.step).toBe(DownloadStep.DOWNLOADING)
  })

  it('says what each job is after and who asked for it', async () => {
    const [request, redownload] = await ctx.db
      .insert(cinemaDownloadJobs)
      .values([
        {
          tmdbMovieId: 603,
          displayTitle: 'The Matrix',
          priority: 'high',
          mode: 'asap',
          audioLanguage: 'en',
          requestedAudioLanguage: 'hi',
          originalLanguage: 'en',
          targetPreset: 'play_now',
        },
        {
          tmdbMovieId: 604,
          displayTitle: 'The Matrix Reloaded',
          kind: 'redownload',
          redownloadReason: 'missing_audio',
          priority: 'low',
          mode: 'when_ready',
          targetPreset: '1080p',
        },
      ])
      .returning()
    const asked = { mode: RequestMode.ASAP, priority: RequestPriority.HIGH }
    // The viewer asks twice and is named once, ahead of the admin who joined later.
    await createDownloadJobEvents(ctx.db, [
      {
        jobId: request!.id,
        kind: 'requested',
        details: asked,
        userId: viewer.id,
      },
      { jobId: request!.id, kind: 'joined', details: asked, userId: admin.id },
      { jobId: request!.id, kind: 'joined', details: asked, userId: viewer.id },
    ])

    const { jobs } = await sourcesClient(admin.headers).listDownloadJobs({})

    expect(jobs.find((job) => job.id === request!.id)).toMatchObject({
      kind: DownloadJobKind.REQUEST,
      mode: RequestMode.ASAP,
      redownloadReason: RedownloadReason.UNSPECIFIED,
      audioLanguage: 'en',
      requestedAudioLanguage: 'hi',
      originalLanguage: 'en',
      requesterNames: ['jobs-viewer', 'jobs-admin'],
      targetPreset: QualityPreset.QUALITY_PRESET_PLAY_NOW,
    })
    expect(jobs.find((job) => job.id === redownload!.id)).toMatchObject({
      kind: DownloadJobKind.REDOWNLOAD,
      mode: RequestMode.WHEN_READY,
      redownloadReason: RedownloadReason.MISSING_AUDIO,
      audioLanguage: '',
      requesterNames: [],
      targetPreset: QualityPreset.QUALITY_PRESET_1080P,
    })
  })

  it('lists only jobs in the asked statuses', async () => {
    const rows = await ctx.db
      .insert(cinemaDownloadJobs)
      .values(
        (['downloading', 'queued', 'ready'] as const).map((status, index) => ({
          tmdbMovieId: 600 + index,
          displayTitle: `Movie ${index}`,
          priority: 'high' as const,
          mode: 'when_ready' as const,
          status,
        })),
      )
      .returning()
    const [running, queued] = rows.map((row) => row.id)

    const client = sourcesClient(admin.headers)
    const active = await client.listDownloadJobs({
      statuses: [DownloadJobStatus.DOWNLOADING, DownloadJobStatus.QUEUED],
    })
    expect(active.jobs.map((job) => job.id).sort()).toEqual(
      [running, queued].sort(),
    )
    const all = await client.listDownloadJobs({})
    expect(all.jobs).toHaveLength(3)
  })

  it('searches job titles across every page', async () => {
    await ctx.db.insert(cinemaDownloadJobs).values(
      ['Arrival', 'Blade Runner', 'Blade Runner 2049'].map((title, index) => ({
        tmdbMovieId: 700 + index,
        displayTitle: title,
        priority: 'high' as const,
        mode: 'when_ready' as const,
        status: 'ready' as const,
      })),
    )
    const client = sourcesClient(admin.headers)
    const titles: string[] = []
    let pageToken = ''
    do {
      const page = await client.listDownloadJobs({
        query: 'BLADE',
        pageSize: 1,
        pageToken,
      })
      titles.push(...page.jobs.map((job) => job.displayTitle))
      pageToken = page.nextPageToken
    } while (pageToken)
    expect(titles.sort()).toEqual(['Blade Runner', 'Blade Runner 2049'])
    expect((await client.listDownloadJobs({ query: 'r_n' })).jobs).toEqual([])
  })

  it('fails with InvalidArgument for an unspecified status', async () => {
    expect(
      await codeOf(
        sourcesClient(admin.headers).listDownloadJobs({
          statuses: [DownloadJobStatus.UNSPECIFIED],
        }),
      ),
    ).toBe(Code.InvalidArgument)
  })
})

describe('ListQueuedDownloadJobs', () => {
  it('lists queued jobs in claim order, not by age', async () => {
    const minutesAgo = (minutes: number) =>
      new Date(Date.now() - minutes * 60_000)
    await ctx.db.insert(cinemaDownloadJobs).values([
      {
        tmdbMovieId: 701,
        displayTitle: 'Upgrade',
        kind: 'upgrade' as const,
        priority: 'high' as const,
        mode: 'when_ready' as const,
        createdAt: minutesAgo(30),
      },
      {
        tmdbMovieId: 702,
        displayTitle: 'When ready',
        priority: 'high' as const,
        mode: 'when_ready' as const,
        createdAt: minutesAgo(20),
      },
      {
        tmdbMovieId: 703,
        displayTitle: 'Play now',
        priority: 'low' as const,
        mode: 'asap' as const,
        createdAt: minutesAgo(10),
      },
      {
        tmdbMovieId: 704,
        displayTitle: 'Running',
        priority: 'high' as const,
        mode: 'asap' as const,
        status: 'downloading' as const,
      },
    ])

    const client = sourcesClient(admin.headers)
    const all = await client.listQueuedDownloadJobs({})
    expect(all.jobs.map((job) => job.displayTitle)).toEqual([
      'Play now',
      'When ready',
      'Upgrade',
    ])
    expect(all.jobs.map((job) => job.kind)).toEqual([
      DownloadJobKind.REQUEST,
      DownloadJobKind.REQUEST,
      DownloadJobKind.UPGRADE,
    ])
    expect(all.more).toBe(false)

    const front = await client.listQueuedDownloadJobs({ pageSize: 2 })
    expect(front.jobs.map((job) => job.displayTitle)).toEqual([
      'Play now',
      'When ready',
    ])
    expect(front.more).toBe(true)
  })

  it('gives a viewer PermissionDenied', async () => {
    expect(
      await codeOf(sourcesClient(viewer.headers).listQueuedDownloadJobs({})),
    ).toBe(Code.PermissionDenied)
  })
})

describe('WatchDownloadStats', () => {
  const lease = () => ({
    leaseToken: crypto.randomUUID(),
    leaseExpiresAt: new Date(Date.now() + 60_000),
  })
  const stats = (bytesPerSecond: number) => ({
    bytesPerSecond,
    averageBytesPerSecond: bytesPerSecond,
    secondsLeft: 30,
    swarm: {
      piecesDone: 3,
      piecesTotal: 10,
      connectedSeeders: 4,
      activePeers: 5,
      knownPeers: 9,
      peersShared: false,
    },
  })

  it('gives a viewer PermissionDenied', async () => {
    const stream = sourcesClient(viewer.headers).watchDownloadStats({})
    expect(await codeOf(stream[Symbol.asyncIterator]().next())).toBe(
      Code.PermissionDenied,
    )
  })

  it('sends a snapshot on open, then a new report within a second', async () => {
    const jobId = crypto.randomUUID()
    const jobLease = lease()
    liveDownloadStats.recordJob(jobId, jobLease, {
      stats: stats(100),
      conversion: null,
      copy: null,
      saving: null,
    })
    const abort = new AbortController()
    const stream = sourcesClient(admin.headers)
      .watchDownloadStats({}, { signal: abort.signal })
      [Symbol.asyncIterator]()
    try {
      const first = (await stream.next()).value!
      const job = first.jobs.find((j: LiveDownloadJob) => j.jobId === jobId)
      expect(job?.stats?.bytesPerSecond).toBe(100n)
      expect(job?.stats?.swarm?.connectedSeeders).toBe(4)
      expect(job?.speedHistory).toBeDefined()

      liveDownloadStats.recordJob(jobId, jobLease, {
        stats: stats(250),
        conversion: null,
        copy: null,
        saving: null,
      })
      const started = Date.now()
      for (;;) {
        const next = (await stream.next()).value!
        if (
          next.jobs.find((j: LiveDownloadJob) => j.jobId === jobId)?.stats
            ?.bytesPerSecond === 250n
        ) {
          break
        }
      }
      expect(Date.now() - started).toBeLessThan(1_500)
    } finally {
      abort.abort()
    }
  })

  it('ends open streams on the module stop hook at shutdown', async () => {
    const jobsModule = modules.find(
      (m) => m.name === 'cinema-sources-job-admin',
    )!
    const stream = sourcesClient(admin.headers)
      .watchDownloadStats({})
      [Symbol.asyncIterator]()
    try {
      await stream.next()
      const started = Date.now()
      await jobsModule.stop!()
      while (!(await stream.next()).done) {
        // Drains anything sent before the stop.
      }
      expect(Date.now() - started).toBeLessThan(1_500)
    } finally {
      await jobsModule.start!(ctx)
    }
  })
})
