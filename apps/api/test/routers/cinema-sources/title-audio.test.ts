import { Code, ConnectError, createClient } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { CatalogKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createAudioTracks } from '#/data/cinema/audio/create-audio-tracks.js'
import { getDownloadJobEvents } from '#/data/cinema/download-job-event/get-download-job-event.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import { cinemaTitleAudio } from '#/db/schemas/cinema/title-audio.js'
import { TmdbError } from '#/lib/tmdb/index.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { cinemaSeed } from '#test/support/cinema.js'
import { createTestContext, type TestUser } from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { fakeTmdbClient } from '#test/support/tmdb.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

// Titles outside the library that the fake TMDB knows the language of.
const RRR_TMDB_ID = 579974
const FRIEREN_TMDB_ID = 209867

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let alice: TestUser
let bob: TestUser
let outsider: TestUser

const seed = cinemaSeed(() => ctx)
const movieLanguage = vi.fn(async (_id: number): Promise<string | null> => 'te')
const seriesLanguage = vi.fn(
  async (_id: number): Promise<string | null> => 'ja',
)

function sources(account: TestUser) {
  return createClient(
    CinemaSourcesService,
    createConnectTransport({
      baseUrl: `http://api.test${RPC_PREFIX}`,
      fetch: async (input, init) => app.request(new Request(input, init)),
      interceptors: [
        (next) => (req) => {
          account.headers.forEach((value, key) => req.header.set(key, value))
          return next(req)
        },
      ],
    }),
  )
}

const movie = (tmdbMovieId: number) => ({
  target: { case: 'tmdbMovieId' as const, value: tmdbMovieId },
})

const episode = (
  tmdbSeriesId: number,
  seasonNumber: number,
  episodeNumber: number,
) => ({
  target: {
    case: 'episode' as const,
    value: { tmdbSeriesId, seasonNumber, episodeNumber },
  },
})

// The audio fields of each target's status, in order.
async function audioOf(
  account: TestUser,
  ...targets: (ReturnType<typeof movie> | ReturnType<typeof episode>)[]
) {
  const { titles } = await sources(account).getRequestStatuses({ targets })
  return titles.map((title) => ({
    original: title.originalLanguage,
    main: title.mainAudioLanguage,
    stored: title.storedAudioLanguages,
  }))
}

async function addTracks(
  mediaFileId: string,
  ...tracks: { language: string | null; label?: string; isDefault?: boolean }[]
) {
  await createAudioTracks(
    ctx.db,
    mediaFileId,
    tracks.map((track, streamIndex) => ({ streamIndex, ...track })),
  )
}

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  return promise.then(
    () => 'ok' as const,
    (err: unknown) => ConnectError.from(err).code,
  )
}

beforeAll(async () => {
  database = await createTestDatabase()
  ctx = createTestContext(database, {
    tmdb: fakeTmdbClient({
      getMovieOriginalLanguage: movieLanguage,
      getSeriesOriginalLanguage: seriesLanguage,
    }),
  })
  app = createApp(ctx, await loadModules())
  alice = await seed.makeUserInHousehold('alice@example.com', 'A', ['cinema'])
  bob = await seed.makeUserInHousehold('bob@example.com', 'B', ['cinema'])
  outsider = await seed.makeUserInHousehold('eve@example.com', 'E', ['photos'])
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  movieLanguage.mockClear()
  seriesLanguage.mockClear()
  await ctx.db.delete(cinemaTitleAudio)
})

describe('audio languages on GetRequestStatuses', () => {
  it('reports the original language of a show nobody has requested, asking TMDB once for all its episodes', async () => {
    const nobodyChose = { original: 'ja', main: '', stored: [] }
    expect(
      await audioOf(
        alice,
        episode(FRIEREN_TMDB_ID, 1, 1),
        episode(FRIEREN_TMDB_ID, 1, 2),
        episode(FRIEREN_TMDB_ID, 2, 1),
      ),
    ).toEqual([nobodyChose, nobodyChose, nobodyChose])
    expect(seriesLanguage).toHaveBeenCalledExactlyOnceWith(FRIEREN_TMDB_ID)
  })

  it('reports each stored copy its own languages, without asking TMDB for a known original', async () => {
    const series = await seed.insertSeries({ originalLanguage: 'ja' })
    const files = []
    for (const [seasonNumber, episodeNumber] of [
      [1, 1],
      [1, 2],
      [2, 2],
    ] as const) {
      const row = await seed.insertEpisode(series.id, {
        seasonNumber,
        episodeNumber,
      })
      files.push(await seed.attachFile({ episodeId: row.id }))
    }
    await addTracks(
      files[0]!.id,
      { language: 'en' },
      { language: 'ja', isDefault: true },
      { language: 'ja' },
      { language: 'fr', label: "Director's Commentary" },
    )
    await addTracks(files[1]!.id, { language: 'ja' }, { language: null })
    await addTracks(files[2]!.id, { language: 'fil' })
    const stored = await seed.insertMovie({ originalLanguage: 'sh' })
    const movieFile = await seed.attachFile({ movieId: stored.id })
    await addTracks(movieFile.id, { language: 'sr-Latn' })

    expect(
      await audioOf(
        alice,
        episode(series.tmdbId, 1, 1),
        episode(series.tmdbId, 1, 2),
        episode(series.tmdbId, 1, 3),
        episode(series.tmdbId, 2, 2),
        movie(stored.tmdbId),
      ),
    ).toEqual([
      { original: 'ja', main: '', stored: ['ja', 'en'] },
      { original: 'ja', main: '', stored: ['ja', 'und'] },
      { original: 'ja', main: '', stored: [] },
      { original: 'ja', main: '', stored: ['tl'] },
      { original: 'sh', main: '', stored: ['sh'] },
    ])
    expect(seriesLanguage).not.toHaveBeenCalled()
    expect(movieLanguage).not.toHaveBeenCalled()
  })

  it('looks up only a few titles on TMDB at a time', async () => {
    let running = 0
    let most = 0
    movieLanguage.mockImplementation(async (id) => {
      most = Math.max(most, ++running)
      await new Promise((resolve) => setImmediate(resolve))
      running--
      return id % 2 ? 'te' : 'hi'
    })
    const ids = Array.from({ length: 25 }, (_, i) => 900_000 + i)
    const audio = await audioOf(alice, ...ids.map(movie))
    movieLanguage.mockImplementation(async () => 'te')

    expect(audio.map((a) => a.original)).toEqual(
      ids.map((id) => (id % 2 ? 'te' : 'hi')),
    )
    expect(most).toBe(10)
  })

  it('answers without the original language while TMDB is down', async () => {
    movieLanguage.mockRejectedValueOnce(new TmdbError('unavailable', 'down'))
    expect(await audioOf(alice, movie(RRR_TMDB_ID))).toEqual([
      { original: '', main: '', stored: [] },
    ])
  })
})

describe('SetTitleAudio', () => {
  function setAudio(
    account: TestUser,
    kind: CatalogKind,
    tmdbId: number,
    audioLanguage: string,
  ) {
    return sources(account).setTitleAudio({
      title: { kind, tmdbId },
      audioLanguage,
    })
  }

  it("changes a movie's main audio for every viewer", async () => {
    await setAudio(bob, CatalogKind.MOVIE, RRR_TMDB_ID, 'te')
    await setAudio(alice, CatalogKind.MOVIE, RRR_TMDB_ID, 'hi')

    const hindi = [{ original: 'te', main: 'hi', stored: [] }]
    expect(await audioOf(alice, movie(RRR_TMDB_ID))).toEqual(hindi)
    expect(await audioOf(bob, movie(RRR_TMDB_ID))).toEqual(hindi)
  })

  it('covers every episode of a show, but not a movie with the same TMDB ID', async () => {
    await setAudio(alice, CatalogKind.SERIES, FRIEREN_TMDB_ID, 'en')

    const audio = await audioOf(
      bob,
      episode(FRIEREN_TMDB_ID, 1, 1),
      episode(FRIEREN_TMDB_ID, 2, 5),
      movie(FRIEREN_TMDB_ID),
    )
    expect(audio.map((a) => a.main)).toEqual(['en', 'en', ''])
  })

  describe('with jobs for the title', () => {
    const CANDIDATE = {
      sourceId: '00000000-0000-4000-8000-000000000001',
      sourceName: 'Test Source',
      streamTitle: 'Japanese pack',
      transport: 'bittorrent' as const,
      infoHash: 'a'.repeat(40),
    }

    async function addJob(
      episodeNumber: number,
      values: Partial<typeof cinemaDownloadJobs.$inferInsert> = {},
    ) {
      const [row] = await ctx.db
        .insert(cinemaDownloadJobs)
        .values({
          tmdbSeriesId: FRIEREN_TMDB_ID,
          seasonNumber: 1,
          episodeNumber,
          displayTitle: 'Frieren',
          priority: 'medium',
          originalLanguage: 'ja',
          candidates: [CANDIDATE],
          attempts: 1,
          ...values,
        })
        .returning()
      return row!
    }

    async function jobRow(id: string) {
      const [row] = await ctx.db
        .select()
        .from(cinemaDownloadJobs)
        .where(eq(cinemaDownloadJobs.id, id))
      return row!
    }

    beforeEach(async () => {
      await ctx.db.delete(cinemaDownloadJobs)
    })

    it('ranks a queued request again for the new language, once the episode is out', async () => {
      const releaseAt = new Date('2099-01-01T00:00:00Z')
      const job = await addJob(1, { releaseAt, audioCheck: false })
      const otherShow = await addJob(1, { tmdbSeriesId: 1 })

      await setAudio(alice, CatalogKind.SERIES, FRIEREN_TMDB_ID, 'hi')

      expect(await jobRow(job.id)).toMatchObject({
        status: 'queued',
        audioLanguage: 'hi',
        requestedAudioLanguage: 'hi',
        audioCheck: true,
        candidates: null,
        attempts: 0,
        nextRankAt: releaseAt,
      })
      expect(await jobRow(otherShow.id)).toEqual(otherShow)
    })

    it('does not restart a running job, or one already in the language', async () => {
      const running = await addJob(1, { status: 'downloading' })
      const same = await addJob(2, { requestedAudioLanguage: 'hi' })

      await setAudio(alice, CatalogKind.SERIES, FRIEREN_TMDB_ID, 'hi')

      expect(await jobRow(running.id)).toEqual(running)
      expect(await jobRow(same.id)).toEqual(same)
    })

    it('ranks an upgrade a viewer joined again, and keeps the request', async () => {
      const job = await addJob(1, { kind: 'upgrade' })
      await ctx.db
        .insert(cinemaRequests)
        .values({ userId: bob.id, jobId: job.id, priority: 'medium' })

      await setAudio(alice, CatalogKind.SERIES, FRIEREN_TMDB_ID, 'hi')

      expect(await jobRow(job.id)).toMatchObject({
        status: 'queued',
        audioLanguage: 'hi',
        candidates: null,
      })
    })

    it('counts the downloads a change affects, whoever requested them, and changes none', async () => {
      const request = async (job: { id: string }) => {
        await ctx.db
          .insert(cinemaRequests)
          .values({ userId: bob.id, jobId: job.id, priority: 'medium' })
        return job
      }
      const waiting = await request(await addJob(1))
      await request(await addJob(2, { seasonNumber: 2, kind: 'upgrade' }))
      await request(await addJob(3, { status: 'downloading' }))
      // Asked for in Hindi, but no release had it.
      await request(
        await addJob(4, {
          status: 'downloading',
          requestedAudioLanguage: 'hi',
          audioLanguage: 'ja',
        }),
      )
      // Already in Hindi, done, another show's, or running with nobody waiting for it.
      await request(await addJob(5, { requestedAudioLanguage: 'hi' }))
      await request(
        await addJob(6, { status: 'downloading', audioLanguage: 'hi' }),
      )
      await request(await addJob(7, { status: 'ready' }))
      await request(await addJob(1, { tmdbSeriesId: 1 }))
      await addJob(8, { kind: 'upgrade' })
      const before = await jobRow(waiting.id)

      const check = (audioLanguage: string) =>
        sources(alice).checkTitleAudioChange({
          title: { kind: CatalogKind.SERIES, tmdbId: FRIEREN_TMDB_ID },
          audioLanguage,
        })
      expect(await check('hi')).toMatchObject({
        waitingDownloads: 2,
        runningDownloads: 2,
      })
      expect(await check('ja')).toMatchObject({
        waitingDownloads: 1,
        runningDownloads: 1,
      })
      expect(await jobRow(waiting.id)).toEqual(before)
    })

    it('cancels upgrades and language re-downloads, and switches other re-downloads', async () => {
      const upgrade = await addJob(1, { kind: 'upgrade' })
      const language = await addJob(2, {
        kind: 'redownload',
        redownloadReason: 'missing_audio',
      })
      const conversion = await addJob(3, {
        kind: 'redownload',
        redownloadReason: 'conversion_rule',
      })

      await setAudio(alice, CatalogKind.SERIES, FRIEREN_TMDB_ID, 'hi')

      for (const job of [upgrade, language]) {
        expect((await jobRow(job.id)).status).toBe('cancelled')
        const events = await getDownloadJobEvents(ctx.db, job.id)
        expect(events.map(({ event }) => [event.kind, event.userId])).toEqual([
          ['cancelled', alice.id],
        ])
      }
      expect(await jobRow(conversion.id)).toMatchObject({
        status: 'queued',
        audioLanguage: 'hi',
        requestedAudioLanguage: 'hi',
        candidates: [CANDIDATE],
        attempts: 1,
      })
    })
  })

  it('refuses a missing title, a bad language, and a caller without Cinema access', async () => {
    const { MOVIE, UNSPECIFIED } = CatalogKind
    const refused = [
      sources(alice).setTitleAudio({ audioLanguage: 'hi' }),
      setAudio(alice, UNSPECIFIED, RRR_TMDB_ID, 'hi'),
      setAudio(alice, MOVIE, 0, 'hi'),
      setAudio(alice, MOVIE, RRR_TMDB_ID, ''),
      setAudio(alice, MOVIE, RRR_TMDB_ID, 'HI'),
      setAudio(alice, MOVIE, RRR_TMDB_ID, 'hin'),
      sources(alice).checkTitleAudioChange({ audioLanguage: 'hi' }),
    ]
    expect(await Promise.all(refused.map(codeOf))).toEqual(
      refused.map(() => Code.InvalidArgument),
    )
    expect(await codeOf(setAudio(outsider, MOVIE, RRR_TMDB_ID, 'hi'))).toBe(
      Code.PermissionDenied,
    )
    expect(
      await codeOf(
        sources(outsider).checkTitleAudioChange({
          title: { kind: MOVIE, tmdbId: RRR_TMDB_ID },
          audioLanguage: 'hi',
        }),
      ),
    ).toBe(Code.PermissionDenied)
    expect(await ctx.db.select().from(cinemaTitleAudio)).toEqual([])
  })
})
