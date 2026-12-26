import { randomUUID } from 'node:crypto'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CinemaService,
  NoPlayableSourceErrorSchema,
  NoPlayableSourceReason,
  QualityTier,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { READ_TICKET_TTL_SECONDS, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createHouseholdFor } from '#/auth/server-helpers.js'
import { createObjectLayout } from '#/data/cinema/object-layout/create-object-layout.js'
import { createTitleAudioIfNone } from '#/data/cinema/title-audio/create-title-audio.js'
import { createVideoVariant } from '#/data/cinema/video-variant/create-video-variant.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaAudioTracks,
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaVideoVariants,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { cinemaPlaybackEvents } from '#/db/schemas/cinema/storage.js'
import { iamHouseholds, iamObjectClaims } from '#/db/schemas/iam.js'
import {
  HLS_EXPIRES_PARAM,
  HLS_SIGNATURE_PARAM,
  PROGRESS_LINK_VIEWER_PARAM,
} from '#/routers/cinema/constants.js'
import { CINEMA_HLS_PATH, CINEMA_PROGRESS_PATH, RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { videoLayout, VIDEOS } from '#test/support/cinema-videos.js'
import {
  createTestContext,
  signUp,
  type TestUser,
} from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { captureLogs } from '#test/support/logs.js'
import { eq, sql } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let superAdmin: TestUser
let householdSuperAdmin: TestUser
let alice: TestUser
let bob: TestUser
let photosOnlyMember: TestUser
let homelessUser: TestUser
let nextTmdbId = 8000

function cinemaClient(
  headers?: Headers,
  options: { useHttpGet?: boolean } = {},
): Client<typeof CinemaService> {
  return createClient(
    CinemaService,
    createConnectTransport({
      baseUrl: `http://api.test${RPC_PREFIX}`,
      useHttpGet: options.useHttpGet ?? false,
      fetch: async (input, init) => app.request(new Request(input, init)),
      interceptors: [
        (next) => (req) => {
          headers?.forEach((value, key) => req.header.set(key, value))
          return next(req)
        },
      ],
    }),
  )
}

async function catchConnectError(
  promise: Promise<unknown>,
): Promise<ConnectError | null> {
  try {
    await promise
    return null
  } catch (err) {
    return ConnectError.from(err)
  }
}

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  const err = await catchConnectError(promise)
  return err ? err.code : 'ok'
}

function uniqueTmdbId(): number {
  nextTmdbId += 1
  return nextTmdbId
}

function movieRef(movieId: string) {
  return { target: { case: 'movieId' as const, value: movieId } }
}

function episodeRef(episodeId: string) {
  return { target: { case: 'episodeId' as const, value: episodeId } }
}

async function insertMovie(
  overrides: Partial<typeof cinemaMovies.$inferInsert> = {},
) {
  const [row] = await database.db
    .insert(cinemaMovies)
    .values({
      tmdbId: uniqueTmdbId(),
      title: 'Arrival',
      releaseYear: 2016,
      runtimeMinutes: 116,
      ...overrides,
    })
    .returning()
  return row!
}

async function insertEpisode(
  overrides: Partial<typeof cinemaEpisodes.$inferInsert> = {},
) {
  const [series] = await database.db
    .insert(cinemaSeries)
    .values({
      tmdbId: uniqueTmdbId(),
      title: 'Andor',
      firstAirYear: 2022,
    })
    .returning()
  const [episode] = await database.db
    .insert(cinemaEpisodes)
    .values({
      seriesId: series!.id,
      tmdbId: uniqueTmdbId(),
      seasonNumber: 1,
      episodeNumber: 1,
      title: 'Kassa',
      runtimeMinutes: 42,
      ...overrides,
    })
    .returning()
  return { series: series!, episode: episode! }
}

// Inserts an object claim, so the object counts as stored.
async function claimObject(
  prefix: string,
  bytes = 1024n,
  releasedAt: Date | null = null,
) {
  const objectId = `${prefix}-${randomUUID()}`
  await database.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes, releasedAt })
  return objectId
}

// A stored media file. It has HLS by default: a video variant and one English audio track
// stored on its own. Turn either off to build a file GetPlayback cannot play.
// releasedAt releases the MP4's claim, or the video variant's when the file has no MP4.
async function attachClaimedFile(options: {
  movieId?: string
  episodeId?: string
  filename?: string
  sizeBytes?: bigint
  releasedAt?: Date | null
  // False for a file stored only as HLS pieces.
  mp4?: boolean
  videoVariant?: boolean
  audio?: boolean
}) {
  const releasedAt = options.releasedAt ?? null
  const objectId =
    options.mp4 === false
      ? null
      : await claimObject('obj', options.sizeBytes ?? 4096n, releasedAt)
  const [row] = await database.db
    .insert(cinemaMediaFiles)
    .values({
      objectId,
      filename: options.filename ?? 'movie.mp4',
      movieId: options.movieId ?? null,
      episodeId: options.episodeId ?? null,
      container: 'mp4',
    })
    .returning()
  if (options.videoVariant ?? true) {
    await database.db.insert(cinemaVideoVariants).values({
      mediaFileId: row!.id,
      objectId: await claimObject(
        'obj-video',
        options.sizeBytes ?? 4096n,
        objectId ? null : releasedAt,
      ),
    })
  }
  if (options.audio ?? true) {
    await database.db.insert(cinemaAudioTracks).values({
      mediaFileId: row!.id,
      streamIndex: 1,
      language: 'en',
      label: 'English',
      codec: 'aac',
      channels: 2,
      isDefault: true,
      objectId: await claimObject('obj-audio'),
    })
  }
  return row!
}

beforeAll(async () => {
  database = await createTestDatabase()
  ctx = createTestContext(database)
  app = createApp(ctx, await loadModules())

  superAdmin = await signUp(ctx, 'super@example.com')
  householdSuperAdmin = await signUp(ctx, 'hh-super@example.com')
  alice = await signUp(ctx, 'alice@example.com')
  bob = await signUp(ctx, 'bob@example.com')
  photosOnlyMember = await signUp(ctx, 'photos@example.com')
  homelessUser = await signUp(ctx, 'homeless@example.com')

  for (const admin of [superAdmin, householdSuperAdmin]) {
    await database.db
      .update(user)
      .set({ role: SUPER_ADMIN_ROLE })
      .where(eq(user.id, admin.id))
  }

  const cinemaHousehold = await createHouseholdFor(ctx, alice.id, 'Cinema Home')
  await database.db.insert(iamHouseholds).values({
    householdId: cinemaHousehold.id,
    enabledApps: ['cinema'],
  })
  await ctx.auth.api.addMember({
    body: {
      userId: bob.id,
      organizationId: cinemaHousehold.id,
      role: 'member',
    },
  })

  const photosHousehold = await createHouseholdFor(
    ctx,
    photosOnlyMember.id,
    'Photos Only',
  )
  await database.db.insert(iamHouseholds).values({
    householdId: photosHousehold.id,
    enabledApps: ['photos'],
  })
  await ctx.auth.api.addMember({
    body: {
      userId: householdSuperAdmin.id,
      organizationId: photosHousehold.id,
      role: 'member',
    },
  })
}, 120_000)

beforeEach(async () => {
  await database.db.delete(cinemaPlaybackEvents)
  await database.db.delete(cinemaWatchProgress)
  await database.db.delete(cinemaMediaFiles)
  await database.db.delete(cinemaEpisodes)
  await database.db.delete(cinemaSeries)
  await database.db.delete(cinemaMovies)
  await database.db.delete(iamObjectClaims)
})

afterAll(async () => {
  await database?.drop()
})

describe('Cinema access guard', () => {
  const calls: [
    string,
    (c: Client<typeof CinemaService>, movieId: string) => Promise<unknown>,
  ][] = [
    ['GetPlayback', (c, id) => c.getPlayback({ target: movieRef(id) })],
    ['GetPlaybackFile', (c, id) => c.getPlaybackFile({ target: movieRef(id) })],
  ]

  it.each(calls)('%s rejects unauthenticated callers', async (_name, call) => {
    const movie = await insertMovie()
    await attachClaimedFile({ movieId: movie.id })
    expect(await codeOf(call(cinemaClient(), movie.id))).toBe(
      Code.Unauthenticated,
    )
  })

  it.each(calls)(
    '%s refuses a household without Cinema turned on',
    async (_name, call) => {
      const movie = await insertMovie()
      await attachClaimedFile({ movieId: movie.id })
      expect(
        await codeOf(call(cinemaClient(photosOnlyMember.headers), movie.id)),
      ).toBe(Code.PermissionDenied)
    },
  )

  it.each(calls)(
    '%s refuses a regular user with no household',
    async (_name, call) => {
      const movie = await insertMovie()
      await attachClaimedFile({ movieId: movie.id })
      expect(
        await codeOf(call(cinemaClient(homelessUser.headers), movie.id)),
      ).toBe(Code.FailedPrecondition)
    },
  )

  it('allows household members with Cinema and Super-Admins with or without a Cinema household', async () => {
    const movie = await insertMovie()
    await attachClaimedFile({
      movieId: movie.id,
      filename: 'Arrival.mp4',
      sizeBytes: 2048n,
    })

    for (const caller of [bob, superAdmin, householdSuperAdmin]) {
      const client = cinemaClient(caller.headers)
      const playback = await client.getPlayback({ target: movieRef(movie.id) })
      expect(playback.sources).toHaveLength(1)
    }
  })
})

describe('target validation and missing files', () => {
  it('rejects unset, empty, or malformed targets with InvalidArgument', async () => {
    const client = cinemaClient(alice.headers)
    const badTargets = [
      undefined,
      { target: { case: undefined } },
      movieRef(''),
      movieRef('   '),
      movieRef('not-a-uuid'),
      episodeRef(''),
      episodeRef('not-a-uuid'),
    ]

    for (const target of badTargets) {
      expect(await codeOf(client.getPlayback({ target }))).toBe(
        Code.InvalidArgument,
      )
    }
  })

  it('returns NotFound when the requested movie or episode does not exist', async () => {
    const client = cinemaClient(alice.headers)
    for (const target of [movieRef(randomUUID()), episodeRef(randomUUID())]) {
      const playbackErr = await catchConnectError(
        client.getPlayback({ target }),
      )
      expect(playbackErr?.code).toBe(Code.NotFound)
      expect(playbackErr?.findDetails(NoPlayableSourceErrorSchema)).toEqual([])
    }
  })

  it('fails GetPlayback with FAILED_PRECONDITION and NoPlayableSourceError when a title has no files', async () => {
    const movie = await insertMovie({ title: 'No File Movie' })
    const { episode } = await insertEpisode({ title: 'No File Episode' })
    const client = cinemaClient(alice.headers)

    const movieErr = await catchConnectError(
      client.getPlayback({ target: movieRef(movie.id) }),
    )
    expect(movieErr?.code).toBe(Code.FailedPrecondition)
    const [movieDetail] = movieErr!.findDetails(NoPlayableSourceErrorSchema)
    expect(movieDetail?.target?.target).toEqual({
      case: 'movieId',
      value: movie.id,
    })
    expect(movieDetail?.reason).toBe(NoPlayableSourceReason.NO_FILE)

    const epErr = await catchConnectError(
      client.getPlayback({ target: episodeRef(episode.id) }),
    )
    expect(epErr?.code).toBe(Code.FailedPrecondition)
    const [epDetail] = epErr!.findDetails(NoPlayableSourceErrorSchema)
    expect(epDetail?.target?.target).toEqual({
      case: 'episodeId',
      value: episode.id,
    })
  })

  it('treats a file whose object claim was released as unavailable', async () => {
    const movie = await insertMovie()
    await attachClaimedFile({
      movieId: movie.id,
      releasedAt: new Date(),
      videoVariant: false,
    })
    const client = cinemaClient(alice.headers)

    const err = await catchConnectError(
      client.getPlayback({ target: movieRef(movie.id) }),
    )
    expect(err?.code).toBe(Code.FailedPrecondition)
    const [detail] = err!.findDetails(NoPlayableSourceErrorSchema)
    expect(detail?.target?.target).toEqual({
      case: 'movieId',
      value: movie.id,
    })
  })
})

describe('resume position and duration', () => {
  it('returns saved resume position when in progress, zero when fresh or finished, and isolates per user', async () => {
    const movie = await insertMovie({ title: 'Interstellar' })
    await attachClaimedFile({ movieId: movie.id })

    const aliceClient = cinemaClient(alice.headers)
    const bobClient = cinemaClient(bob.headers)
    const target = movieRef(movie.id)

    // Starting fresh: zero resume position and unknown duration.
    const fresh = await aliceClient.getPlayback({ target })
    expect(fresh.resumePositionMs).toBe(0n)
    expect(fresh.durationMs).toBe(0n)

    // In progress below 95 percent: resumes at the saved position.
    await aliceClient.reportProgress({
      target,
      positionMs: 1_234_567n,
      durationMs: 10_140_000n,
    })
    const mid = await aliceClient.getPlayback({ target })
    expect(mid.resumePositionMs).toBe(1_234_567n)
    expect(mid.durationMs).toBe(10_140_000n)

    // Bob has independent progress and still starts from zero.
    const bobFresh = await bobClient.getPlayback({ target })
    expect(bobFresh.resumePositionMs).toBe(0n)
    expect(bobFresh.durationMs).toBe(0n)

    // Reaching 95 percent marks finished: resume resets to zero while duration stays known.
    await aliceClient.reportProgress({
      target,
      positionMs: 9_800_000n,
      durationMs: 10_140_000n,
    })
    const finished = await aliceClient.getPlayback({ target })
    expect(finished.resumePositionMs).toBe(0n)
    expect(finished.durationMs).toBe(10_140_000n)

    // Manually marking unwatched keeps duration and starts from zero.
    await aliceClient.setWatched({ target, watched: false })
    const unwatched = await aliceClient.getPlayback({ target })
    expect(unwatched.resumePositionMs).toBe(0n)
    expect(unwatched.durationMs).toBe(10_140_000n)

    // Manually marking watched also resumes from zero while keeping duration.
    await aliceClient.reportProgress({
      target,
      positionMs: 500_000n,
      durationMs: 10_140_000n,
    })
    await aliceClient.setWatched({ target, watched: true })
    const manuallyWatched = await aliceClient.getPlayback({ target })
    expect(manuallyWatched.resumePositionMs).toBe(0n)
    expect(manuallyWatched.durationMs).toBe(10_140_000n)
  })

  it('returns saved resume position and duration for episodes', async () => {
    const { episode } = await insertEpisode({ title: 'Aldhani' })
    await attachClaimedFile({
      episodeId: episode.id,
      filename: 'Andor.S01E04.mp4',
    })

    const aliceClient = cinemaClient(alice.headers)
    const target = episodeRef(episode.id)

    await aliceClient.reportProgress({
      target,
      positionMs: 600_000n,
      durationMs: 2_800_000n,
    })
    const mid = await aliceClient.getPlayback({ target })
    expect(mid.resumePositionMs).toBe(600_000n)
    expect(mid.durationMs).toBe(2_800_000n)

    await aliceClient.reportProgress({
      target,
      positionMs: 2_700_000n,
      durationMs: 2_800_000n,
    })
    const finished = await aliceClient.getPlayback({ target })
    expect(finished.resumePositionMs).toBe(0n)
    expect(finished.durationMs).toBe(2_800_000n)
  })

  it('describes the movie being played', async () => {
    const movie = await insertMovie({ title: 'Dune' })
    await attachClaimedFile({ movieId: movie.id })

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
    })
    expect(playback.movie?.id).toBe(movie.id)
    expect(playback.movie?.title).toBe('Dune')
    expect(playback.series).toBeUndefined()
    expect(playback.episode).toBeUndefined()
    expect(playback.nextEpisode).toBeUndefined()
  })

  it('returns the stored original language of a movie', async () => {
    const movie = await insertMovie({ originalLanguage: 'ja' })
    await attachClaimedFile({ movieId: movie.id })

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
    })
    expect(playback.originalLanguage).toBe('ja')
  })

  it("returns the stored original language of an episode's series", async () => {
    const { series, episode } = await insertEpisode()
    await ctx.db
      .update(cinemaSeries)
      .set({ originalLanguage: 'ko' })
      .where(eq(cinemaSeries.id, series.id))
    await attachClaimedFile({ episodeId: episode.id })

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: episodeRef(episode.id),
    })
    expect(playback.originalLanguage).toBe('ko')
  })

  it('plays a title with no original language', async () => {
    const movie = await insertMovie()
    await attachClaimedFile({ movieId: movie.id })

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
    })
    expect(playback.originalLanguage).toBe('')
    expect(playback.sources).toHaveLength(1)
  })

  it('returns the main audio saved for a movie, and none saved for another', async () => {
    const [saved, other] = [await insertMovie(), await insertMovie()]
    await createTitleAudioIfNone(
      ctx.db,
      { kind: 'movie', tmdbId: saved.tmdbId },
      'hi',
    )
    // A show with the same TMDB ID as the other movie is a different title.
    await createTitleAudioIfNone(
      ctx.db,
      { kind: 'series', tmdbId: other.tmdbId },
      'ja',
    )
    await attachClaimedFile({ movieId: saved.id })
    await attachClaimedFile({ movieId: other.id })

    const client = cinemaClient(alice.headers)
    const playback = await client.getPlayback({ target: movieRef(saved.id) })
    expect(playback.mainAudioLanguage).toBe('hi')
    const plain = await client.getPlayback({ target: movieRef(other.id) })
    expect(plain.mainAudioLanguage).toBe('')
  })

  it("returns the main audio saved for an episode's series", async () => {
    const { series, episode } = await insertEpisode()
    await createTitleAudioIfNone(
      ctx.db,
      { kind: 'series', tmdbId: series.tmdbId },
      'en',
    )
    await attachClaimedFile({ episodeId: episode.id })

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: episodeRef(episode.id),
    })
    expect(playback.mainAudioLanguage).toBe('en')
  })

  it('describes the episode, its series, and the next playable episode', async () => {
    const { series, episode: first } = await insertEpisode({ title: 'Kassa' })
    const addEpisode = async (
      seasonNumber: number,
      episodeNumber: number,
      title: string,
    ) => {
      const [row] = await database.db
        .insert(cinemaEpisodes)
        .values({
          seriesId: series.id,
          tmdbId: uniqueTmdbId(),
          seasonNumber,
          episodeNumber,
          title,
        })
        .returning()
      return row!
    }
    const second = await addEpisode(1, 2, 'That Would Be Me')
    const unplayable = await addEpisode(1, 3, 'Reckoning')
    const seasonTwo = await addEpisode(2, 1, 'One Year Later')
    for (const ep of [first, second, seasonTwo]) {
      await attachClaimedFile({ episodeId: ep.id })
    }
    const client = cinemaClient(alice.headers)

    const playing = await client.getPlayback({ target: episodeRef(second.id) })
    expect(playing.movie).toBeUndefined()
    expect(playing.series?.title).toBe('Andor')
    expect(playing.episode?.id).toBe(second.id)
    expect(playing.episode?.title).toBe('That Would Be Me')
    // Episodes without a file are skipped.
    expect(playing.nextEpisode?.id).toBe(seasonTwo.id)
    expect(playing.nextEpisode?.id).not.toBe(unplayable.id)

    const last = await client.getPlayback({ target: episodeRef(seasonTwo.id) })
    expect(last.episode?.seasonNumber).toBe(2)
    expect(last.nextEpisode).toBeUndefined()
  })

  it('returns audioTracks ordered by isDefault desc then streamIndex asc', async () => {
    const movie = await insertMovie({ title: 'Multi Audio' })
    const file = await attachClaimedFile({ movieId: movie.id, audio: false })

    await database.db.insert(cinemaAudioTracks).values([
      {
        mediaFileId: file.id,
        streamIndex: 2,
        language: 'fr',
        label: 'French',
        codec: 'ac3',
        channels: 6,
        isDefault: false,
        objectId: await claimObject('obj-audio'),
      },
      {
        mediaFileId: file.id,
        streamIndex: 0,
        language: null,
        label: 'Commentary',
        codec: 'aac',
        channels: 2,
        isDefault: false,
        objectId: await claimObject('obj-audio'),
      },
      {
        mediaFileId: file.id,
        streamIndex: 1,
        language: 'en',
        label: 'English',
        codec: 'aac',
        channels: 2,
        isDefault: true,
        objectId: await claimObject('obj-audio'),
      },
    ])

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
    })

    expect(
      playback.audioTracks.map((t) => ({
        streamIndex: t.streamIndex,
        language: t.language,
        label: t.label,
        codec: t.codec,
        channels: t.channels,
        isDefault: t.isDefault,
      })),
    ).toEqual([
      {
        streamIndex: 1,
        language: 'en',
        label: 'English',
        codec: 'aac',
        channels: 2,
        isDefault: true,
      },
      {
        streamIndex: 0,
        language: '',
        label: 'Commentary',
        codec: 'aac',
        channels: 2,
        isDefault: false,
      },
      {
        streamIndex: 2,
        language: 'fr',
        label: 'French',
        codec: 'ac3',
        channels: 6,
        isDefault: false,
      },
    ])
    for (const track of playback.audioTracks) {
      expect(track.id).toMatch(/^[0-9a-f-]{36}$/)
    }
  })

  it('returns only the HLS master playlist, whatever the capabilities', async () => {
    const movie = await insertMovie({ title: 'HLS Movie' })
    const file = await attachClaimedFile({ movieId: movie.id })

    const client = cinemaClient(alice.headers)
    const beforeMs = Date.now()
    const playback = await client.getPlayback({
      target: movieRef(movie.id),
      capabilities: { containers: ['hls'] },
    })

    expect(playback.sources).toHaveLength(1)
    const [hlsSource] = playback.sources
    expect(hlsSource!.mimeType).toBe('application/vnd.apple.mpegurl')

    const hlsUrl = new URL(hlsSource!.url)
    expect(hlsUrl.pathname).toBe(`${CINEMA_HLS_PATH}/${file.id}/master.m3u8`)
    expect(hlsUrl.searchParams.get('exp')).toBeTruthy()
    expect(hlsUrl.searchParams.get('sig')).toBeTruthy()

    const expiresAtMs = timestampDate(hlsSource!.expiresAt!).getTime()
    expect(expiresAtMs).toBeGreaterThanOrEqual(
      beforeMs + (READ_TICKET_TTL_SECONDS - 5) * 1000,
    )

    for (const capabilities of [undefined, { containers: ['mp4'] }]) {
      const other = await client.getPlayback({
        target: movieRef(movie.id),
        capabilities,
      })
      expect(other.sources.map((source) => source.mimeType)).toEqual([
        'application/vnd.apple.mpegurl',
      ])
    }
  })

  it('returns HLS for a file with only some audio tracks stored on their own', async () => {
    const movie = await insertMovie({ title: 'Single Rendition' })
    const file = await attachClaimedFile({ movieId: movie.id })
    await database.db.insert(cinemaAudioTracks).values({
      mediaFileId: file.id,
      streamIndex: 2,
      language: 'es',
      label: 'Spanish',
      codec: 'aac',
      channels: 2,
      isDefault: false,
      objectId: null,
    })

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
    })
    expect(playback.sources.map((source) => source.mimeType)).toEqual([
      'application/vnd.apple.mpegurl',
    ])
  })

  it.each([
    [
      'no audio stored on its own',
      { audio: false },
      true,
      NoPlayableSourceReason.NOT_CONVERTED,
    ],
    [
      'no video variant',
      { videoVariant: false },
      true,
      NoPlayableSourceReason.NOT_CONVERTED,
    ],
    [
      'no audio track at all',
      { audio: false },
      false,
      NoPlayableSourceReason.NO_AUDIO,
    ],
  ])(
    'fails with NoPlayableSourceError and logs nothing for a file with %s',
    async (_name, options, unstoredAudio, reason) => {
      const movie = await insertMovie({ title: 'Missing HLS' })
      const file = await attachClaimedFile({ movieId: movie.id, ...options })
      if (unstoredAudio) {
        await database.db.insert(cinemaAudioTracks).values({
          mediaFileId: file.id,
          streamIndex: 0,
          language: 'en',
          label: 'English',
          codec: 'aac',
          channels: 2,
          isDefault: true,
          objectId: null,
        })
      }

      const err = await catchConnectError(
        cinemaClient(alice.headers).getPlayback({
          target: movieRef(movie.id),
        }),
      )
      expect(err?.code).toBe(Code.FailedPrecondition)
      expect(err?.rawMessage).toBe('movie has no HLS file')
      const [detail] = err!.findDetails(NoPlayableSourceErrorSchema)
      expect(detail?.target?.target).toEqual({
        case: 'movieId',
        value: movie.id,
      })
      expect(detail?.reason).toBe(reason)
      const events = await database.db
        .select()
        .from(cinemaPlaybackEvents)
        .where(eq(cinemaPlaybackEvents.userId, alice.id))
      expect(events).toHaveLength(0)
    },
  )
})

describe('the progress link', () => {
  function postProgress(link: URL, positionMs: number) {
    return app.request(`${link.pathname}${link.search}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ positionMs, durationMs: 600_000 }),
    })
  }

  it('saves progress for the viewer and title it was made for, and expires with the playlist', async () => {
    const movie = await insertMovie()
    await attachClaimedFile({ movieId: movie.id })
    const target = movieRef(movie.id)

    const playback = await cinemaClient(alice.headers).getPlayback({ target })

    const link = new URL(playback.progressUrl)
    expect(link.pathname).toBe(`${CINEMA_PROGRESS_PATH}/movie/${movie.id}`)
    expect(link.searchParams.get(PROGRESS_LINK_VIEWER_PARAM)).toBe(alice.id)
    expect(Number(link.searchParams.get(HLS_EXPIRES_PARAM))).toBe(
      timestampDate(playback.sources[0]!.expiresAt!).getTime() / 1000,
    )

    expect((await postProgress(link, 120_000)).status).toBe(204)
    const again = await cinemaClient(alice.headers).getPlayback({ target })
    expect(again.resumePositionMs).toBe(120_000n)
    expect(again.durationMs).toBe(600_000n)
    const bobs = await cinemaClient(bob.headers).getPlayback({ target })
    expect(bobs.resumePositionMs).toBe(0n)
  })

  it('names the episode in a link made for an episode', async () => {
    const { episode } = await insertEpisode()
    await attachClaimedFile({ episodeId: episode.id })
    const target = episodeRef(episode.id)

    const playback = await cinemaClient(bob.headers).getPlayback({ target })

    const link = new URL(playback.progressUrl)
    expect(link.pathname).toBe(`${CINEMA_PROGRESS_PATH}/episode/${episode.id}`)
    expect((await postProgress(link, 30_000)).status).toBe(204)
    const again = await cinemaClient(bob.headers).getPlayback({ target })
    expect(again.resumePositionMs).toBe(30_000n)
  })

  it("does not take the playlist link's signature, nor the playlist the progress link's", async () => {
    const movie = await insertMovie()
    await attachClaimedFile({ movieId: movie.id })
    const playback = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
    })
    const playlist = new URL(playback.sources[0]!.url)
    const progress = new URL(playback.progressUrl)
    const playlistSignature = playlist.searchParams.get(HLS_SIGNATURE_PARAM)!
    const progressSignature = progress.searchParams.get(HLS_SIGNATURE_PARAM)!

    progress.searchParams.set(HLS_SIGNATURE_PARAM, playlistSignature)
    expect((await postProgress(progress, 120_000)).status).toBe(403)

    playlist.searchParams.set(HLS_SIGNATURE_PARAM, progressSignature)
    const res = await app.request(`${playlist.pathname}${playlist.search}`)
    expect(res.status).toBe(403)

    const again = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
    })
    expect(again.resumePositionMs).toBe(0n)
  })
})

describe('playback events', () => {
  async function eventsFor(userId: string) {
    return database.db
      .select()
      .from(cinemaPlaybackEvents)
      .where(eq(cinemaPlaybackEvents.userId, userId))
  }

  it('logs one playback event per GetPlayback link', async () => {
    const movie = await insertMovie()
    const file = await attachClaimedFile({ movieId: movie.id })

    await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
    })

    const events = await eventsFor(alice.id)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      movieId: movie.id,
      episodeId: null,
      mediaFileId: file.id,
      kind: 'playback',
    })
  })

  it('logs nothing when the title has no file', async () => {
    const movie = await insertMovie()

    expect(
      await codeOf(
        cinemaClient(alice.headers).getPlayback({
          target: movieRef(movie.id),
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(await eventsFor(alice.id)).toHaveLength(0)
  })

  it('still hands out playback links when the event write fails', async () => {
    const movie = await insertMovie()
    await attachClaimedFile({ movieId: movie.id })
    // A constraint no row can meet makes every insert fail without touching the router.
    await database.db.execute(
      sql`alter table cinema.playback_events add constraint reject_all check (false) not valid`,
    )
    const logs = captureLogs()
    try {
      const client = cinemaClient(alice.headers)
      const playback = await client.getPlayback({ target: movieRef(movie.id) })
      expect(playback.sources).toHaveLength(1)
      expect(logs.lines('error')).toHaveLength(1)
    } finally {
      logs.restore()
      await database.db.execute(
        sql`alter table cinema.playback_events drop constraint reject_all`,
      )
    }
    expect(await eventsFor(alice.id)).toHaveLength(0)
  })
})

describe('a file stored only as HLS pieces', () => {
  it('plays over HLS alone, with no MP4 source', async () => {
    const movie = await insertMovie({ title: 'HLS Only' })
    const file = await attachClaimedFile({ movieId: movie.id, mp4: false })
    const client = cinemaClient(alice.headers)

    const playback = await client.getPlayback({
      target: movieRef(movie.id),
      capabilities: { containers: ['hls', 'mp4'] },
    })
    expect(playback.sources.map((source) => source.mimeType)).toEqual([
      'application/vnd.apple.mpegurl',
    ])
    expect(playback.mediaFileId).toBe(file.id)
    expect(
      await client.getPlaybackFile({ target: movieRef(movie.id) }),
    ).toMatchObject({ mediaFileId: file.id })
  })

  it('still plays once the MP4 claim is released', async () => {
    const movie = await insertMovie({ title: 'MP4 Released' })
    const file = await attachClaimedFile({
      movieId: movie.id,
      releasedAt: new Date(),
    })

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
    })
    expect(playback.sources.map((source) => source.mimeType)).toEqual([
      'application/vnd.apple.mpegurl',
    ])
    expect(playback.mediaFileId).toBe(file.id)
  })

  it('is unavailable once its video variant claim is released', async () => {
    const movie = await insertMovie({ title: 'HLS Only, Released' })
    await attachClaimedFile({
      movieId: movie.id,
      mp4: false,
      releasedAt: new Date(),
    })
    const client = cinemaClient(alice.headers)

    expect(
      await codeOf(
        client.getPlayback({
          target: movieRef(movie.id),
          capabilities: { containers: ['hls', 'mp4'] },
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(
      await client.getPlaybackFile({ target: movieRef(movie.id) }),
    ).toMatchObject({ mediaFileId: '' })
  })
})

describe('GetPlaybackFile', () => {
  it('returns the file GetPlayback plays, and empty before any file is stored', async () => {
    const movie = await insertMovie()
    const client = cinemaClient(alice.headers)

    expect(
      await client.getPlaybackFile({ target: movieRef(movie.id) }),
    ).toMatchObject({ mediaFileId: '' })

    const file = await attachClaimedFile({ movieId: movie.id })
    const { mediaFileId } = await client.getPlaybackFile({
      target: movieRef(movie.id),
    })
    expect(mediaFileId).toBe(file.id)
    const playback = await client.getPlayback({ target: movieRef(movie.id) })
    expect(playback.mediaFileId).toBe(file.id)
  })

  it('logs no playback event', async () => {
    const { episode } = await insertEpisode()
    await attachClaimedFile({ episodeId: episode.id })

    await cinemaClient(bob.headers).getPlaybackFile({
      target: episodeRef(episode.id),
    })

    const events = await database.db
      .select()
      .from(cinemaPlaybackEvents)
      .where(eq(cinemaPlaybackEvents.userId, bob.id))
    expect(events).toHaveLength(0)
  })

  it('returns NotFound for a movie never in the library', async () => {
    expect(
      await codeOf(
        cinemaClient(alice.headers).getPlaybackFile({
          target: movieRef(randomUUID()),
        }),
      ),
    ).toBe(Code.NotFound)
  })
})

describe('qualities and players', () => {
  const HLS_BROWSER = { containers: ['hls'], videoCodecs: ['h264', 'hevc'] }
  const APPLE_APP = { ...HLS_BROWSER, hdr: true, dolbyVision: true }

  // A movie with the named videos, the original first, and one audio track.
  async function insertVideos(...names: Array<keyof typeof VIDEOS>) {
    const movie = await insertMovie()
    const ids = names.map((name) => `obj-${name}-${randomUUID()}`)
    const file = await attachClaimedFile({
      movieId: movie.id,
      mp4: false,
      videoVariant: false,
    })
    await database.db.insert(iamObjectClaims).values(
      ids.map((objectId) => ({
        objectId,
        app: 'cinema' as const,
        bytes: 4096n,
      })),
    )
    for (const [index, objectId] of ids.entries()) {
      await createVideoVariant(database.db, file.id, objectId)
      await createObjectLayout(
        database.db,
        objectId,
        videoLayout(VIDEOS[names[index]!]),
      )
    }
    return movieRef(movie.id)
  }

  async function masterBody(url: string) {
    const { pathname, search } = new URL(url)
    const res = await app.request(`${pathname}${search}`)
    expect(res.status).toBe(200)
    return res.text()
  }

  it('lists the qualities this device plays and signs its cap into the master', async () => {
    const target = await insertVideos('hevc_4k_hdr', 'h264_1080p', 'h264_720p')
    const client = cinemaClient(alice.headers)

    const browser = await client.getPlayback({
      target,
      capabilities: {
        ...HLS_BROWSER,
        maxQuality: QualityTier.QUALITY_TIER_720P,
      },
    })
    expect(browser.qualityTiers).toEqual([
      QualityTier.QUALITY_TIER_1080P,
      QualityTier.QUALITY_TIER_720P,
    ])
    const capped = await masterBody(browser.sources[0]!.url)
    expect(capped).toContain('RESOLUTION=1280x720')
    expect(capped).not.toContain('RESOLUTION=1920x1080')

    const appleTv = await client.getPlayback({
      target,
      capabilities: { ...APPLE_APP, maxQuality: QualityTier.QUALITY_TIER_4K },
    })
    expect(appleTv.qualityTiers).toEqual([
      QualityTier.QUALITY_TIER_4K,
      QualityTier.QUALITY_TIER_1080P,
      QualityTier.QUALITY_TIER_720P,
    ])
    expect(await masterBody(appleTv.sources[0]!.url)).toContain(
      'VIDEO-RANGE=PQ',
    )
  })

  it('returns an AirPlay master built for an Apple TV, with the same cap', async () => {
    const target = await insertVideos('hevc_4k_hdr', 'h264_1080p')
    const client = cinemaClient(alice.headers)
    const at = async (maxQuality: QualityTier) => {
      const playback = await client.getPlayback({
        target,
        capabilities: { ...HLS_BROWSER, maxQuality },
      })
      expect(await masterBody(playback.sources[0]!.url)).not.toContain(
        'VIDEO-RANGE=PQ',
      )
      return masterBody(playback.airplaySource!.url)
    }
    expect(await at(QualityTier.QUALITY_TIER_4K)).toContain('VIDEO-RANGE=PQ')
    expect(await at(QualityTier.QUALITY_TIER_1080P)).not.toContain(
      'VIDEO-RANGE=PQ',
    )
  })

  it('lists the surround audio group only for a device that decodes E-AC-3 or AC-3, and always over AirPlay', async () => {
    const target = await insertVideos('h264_1080p')
    await database.db.update(cinemaAudioTracks).set({
      codec: 'eac3',
      channels: 6,
      aacFallbackObjectId: await claimObject('obj-fallback'),
    })
    const client = cinemaClient(alice.headers)
    const audioGroups = async (url: string) =>
      [
        ...(await masterBody(url)).matchAll(/TYPE=AUDIO,GROUP-ID="([^"]+)"/g),
      ].map((match) => match[1])

    const aacOnly = await client.getPlayback({
      target,
      capabilities: { ...HLS_BROWSER, audioCodecs: ['aac', 'opus', 'flac'] },
    })
    expect(await audioGroups(aacOnly.sources[0]!.url)).toEqual(['stereo'])
    expect(await audioGroups(aacOnly.airplaySource!.url)).toEqual([
      'stereo',
      'surround',
    ])

    for (const audioCodecs of [['aac', 'eac3'], ['AC3']]) {
      const dolby = await client.getPlayback({
        target,
        capabilities: { ...HLS_BROWSER, audioCodecs },
      })
      expect(await audioGroups(dolby.sources[0]!.url)).toEqual([
        'stereo',
        'surround',
      ])
    }

    // Without capabilities the link is for the original video alone, which lists both.
    const original = await client.getPlayback({ target })
    expect(await audioGroups(original.sources[0]!.url)).toEqual([
      'stereo',
      'surround',
    ])
  })

  it('refuses Dolby Vision 5 as Apple only where it is not decoded, and logs no playback', async () => {
    const target = await insertVideos('dolby_vision_5')
    const client = cinemaClient(alice.headers)
    const before = await database.db.$count(cinemaPlaybackEvents)
    const err = await catchConnectError(
      client.getPlayback({ target, capabilities: HLS_BROWSER }),
    )
    expect(err?.code).toBe(Code.FailedPrecondition)
    expect(err?.findDetails(NoPlayableSourceErrorSchema)[0]?.reason).toBe(
      NoPlayableSourceReason.APPLE_DEVICES_ONLY,
    )
    expect(await database.db.$count(cinemaPlaybackEvents)).toBe(before)

    const apple = await client.getPlayback({ target, capabilities: APPLE_APP })
    expect(apple.sources).toHaveLength(1)
  })
})
