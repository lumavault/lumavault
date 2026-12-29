import {
  fromJson,
  type JsonValue,
  type MessageInitShape,
} from '@bufbuild/protobuf'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { LumaVaultClient, Namespace } from '@lumavault/sdk'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  CopyKind,
  CopyQueueStep,
  CopySkipReason,
  DownloadFailureKind,
  DownloadJobStatus,
  DownloadStep,
  FileChoiceReason,
  QualityPreset,
  RequestMode,
  RequestPriority,
  SavingPhase,
  StoredQualitySchema,
  ToneMap,
  VideoCodec,
  VideoRange,
  ViewerStep,
  type CopyQueueEntrySchema,
  type DownloadTask,
  type LiveDownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { HOUSEHOLD_OWNER_ROLE, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { verifyTicket } from '#/auth/tickets.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import { DOWNLOAD_JOB_EVENT_SCHEMAS } from '#/data/cinema/download-job-event/constants.js'
import { getDownloadJobEvents } from '#/data/cinema/download-job-event/get-download-job-event.js'
import { requeueExpiredDownloadJobs } from '#/data/cinema/download-job/update-expired-download-job.js'
import { getEvictionFiles } from '#/data/cinema/eviction/get-eviction-files.js'
import { getRecentlyAddedMovies } from '#/data/cinema/movie/get-home-movies.js'
import { getPlayableMovieIdsByTmdbIds } from '#/data/cinema/movie/get-movie.js'
import { getReleaseHistoryForTarget } from '#/data/cinema/release-history/get-release-history.js'
import { createTitleAudioIfNone } from '#/data/cinema/title-audio/create-title-audio.js'
import { listVideoVariantsByMediaFileId } from '#/data/cinema/video-variant/get-video-variant.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import { createInstanceSettingsIfMissing } from '#/data/iam/instance-settings/create-instance-settings.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaAudioTracks,
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaSubtitleTracks,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import {
  cinemaPendingReleases,
  cinemaQualitySettings,
} from '#/db/schemas/cinema/quality.js'
import { cinemaReleaseHistory } from '#/db/schemas/cinema/release-history.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
  type StoredCandidate,
} from '#/db/schemas/cinema/requests.js'
import { cinemaPlaybackEvents } from '#/db/schemas/cinema/storage.js'
import { cinemaTitleAudio } from '#/db/schemas/cinema/title-audio.js'
import { iamInstanceSettings, iamObjectClaims } from '#/db/schemas/iam.js'
import { createStorageGateway } from '#/lib/storage-gateway.js'
import { createTmdbClient, TmdbError } from '#/lib/tmdb/index.js'
import {
  REPLACED_COPY_RELEASE_DELAY_MS,
  STORAGE_WAIT_LIMIT_MS,
  STORAGE_WAIT_RETRY_MS,
} from '#/routers/cinema-sources/constants.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import {
  appDataHooks,
  loadModules,
  type ModuleContext,
} from '#/server/modules.js'
import { removeMediaFile } from '#/services/cinema-library/index.js'
import { liveDownloadStats } from '#/services/cinema-sources/index.js'
import {
  getCinemaLibraryStorage,
  getPoolUsedBytes,
} from '#/services/quotas/index.js'
import { downloaderContact } from '#/services/status/index.js'
import {
  createTestContext,
  signUp,
  TEST_ENV,
  type TestUser,
} from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { startTestGateway, type TestGateway } from '#test/support/gateway.js'
import { TEST_MANIFEST_HASH } from '#test/support/rpc.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

const MOVIE_TMDB_ID = 603
const OTHER_MOVIE_TMDB_ID = 604
const THIRD_MOVIE_TMDB_ID = 605
const SERIES_TMDB_ID = 1396

let database: TestDatabase
let gw: TestGateway
let ctx: ModuleContext
let app: Hono
let admin: TestUser
let viewer: TestUser
// Set by a test to make every TMDB lookup fail as an outage would.
let tmdbDown = false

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

function cinemaClient(headers: Headers): Client<typeof CinemaService> {
  return createClient(
    CinemaService,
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

// What the downloader probes on a converted copy; 1080p H.264 unless a test says otherwise.
function storedQuality(
  preset: QualityPreset = QualityPreset.QUALITY_PRESET_1080P,
): MessageInitShape<typeof StoredQualitySchema> {
  return {
    height: preset === QualityPreset.QUALITY_PRESET_4K ? 2160 : 1080,
    videoCodec: VideoCodec.H264,
    durationMs: 8_160_000n,
    matchedPreset: preset,
  }
}

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
}

// The start of an MP4 file, enough for the container check.
function mp4Bytes(): Uint8Array {
  const buf = new Uint8Array(64)
  const view = new DataView(buf.buffer)
  view.setUint32(0, 24, false)
  buf.set(Buffer.from('ftypisom', 'ascii'), 4)
  buf.set(Buffer.from('isomavc1', 'ascii'), 16)
  return buf
}

function candidate(n: number): StoredCandidate {
  return {
    sourceId: '00000000-0000-4000-8000-000000000001',
    sourceName: 'Test Source',
    streamTitle: `Stream ${n}`,
    transport: 'https',
    httpsUrl: `https://cdn.example.com/${n}.mp4`,
    sizeBytes: 1000 + n,
  }
}

async function queueJob(options: {
  tmdbMovieId?: number
  episode?: [number, number]
  priority?: 'high' | 'medium' | 'low'
  mode?: 'when_ready' | 'asap'
  candidates?: StoredCandidate[] | null
  originalLanguage?: string | null
  audioLanguage?: string | null
  audioCheck?: boolean
  kind?: 'request' | 'upgrade' | 'redownload'
  redownloadReason?: 'conversion_rule' | 'missing_audio'
}): Promise<string> {
  const [row] = await ctx.db
    .insert(cinemaDownloadJobs)
    .values({
      kind: options.kind,
      redownloadReason: options.redownloadReason,
      tmdbMovieId: options.episode
        ? null
        : (options.tmdbMovieId ?? MOVIE_TMDB_ID),
      tmdbSeriesId: options.episode ? SERIES_TMDB_ID : null,
      seasonNumber: options.episode?.[0] ?? null,
      episodeNumber: options.episode?.[1] ?? null,
      displayTitle: 'Some title',
      priority: options.priority ?? 'high',
      mode: options.mode ?? 'when_ready',
      candidates:
        options.candidates === undefined
          ? [candidate(0), candidate(1), candidate(2)]
          : options.candidates,
      originalLanguage: options.originalLanguage ?? null,
      audioLanguage: options.audioLanguage ?? null,
      audioCheck: options.audioCheck ?? true,
    })
    .returning()
  return row!.id
}

async function jobRow(jobId: string) {
  const [row] = await ctx.db
    .select()
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.id, jobId))
  return row!
}

// A job's events oldest first, with their details decoded.
async function jobEvents(jobId: string) {
  const items = await getDownloadJobEvents(ctx.db, jobId)
  return items.map(({ event }) => ({
    kind: event.kind,
    details: fromJson(
      DOWNLOAD_JOB_EVENT_SCHEMAS[event.kind],
      event.details as JsonValue,
    ),
    userId: event.userId,
  }))
}

async function eventKinds(jobId: string): Promise<string[]> {
  return (await jobEvents(jobId)).map((e) => e.kind)
}

// A torrent's file list with the second file chosen, for the given candidate.
function fileChoice(candidateIndex: number) {
  return {
    candidateIndex,
    files: [
      { index: 0, path: 'Movie/sample.mkv', sizeBytes: 10n },
      { index: 1, path: 'Movie/movie.mkv', sizeBytes: 1000n },
    ],
    chosenIndex: 1,
    reason: FileChoiceReason.LARGEST_VIDEO,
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

// One stereo track per language tag, as the downloader probes them. Empty is an untagged track.
function audioTracks(languages: string[]) {
  return languages.map((language, i) => ({
    streamIndex: i + 1,
    language,
    codec: 'aac',
    channels: 2,
    isDefault: i === 0,
  }))
}

async function claim(): Promise<DownloadTask> {
  const res = await sourcesClient(admin.headers).claimDownloadJob({})
  expect(res.task).toBeDefined()
  return res.task!
}

// Uploads a file to the Gateway with a ticket from PrepareDownloadUpload, as the downloader does.
async function store(task: DownloadTask, bytes = mp4Bytes()): Promise<string> {
  const sdk = new LumaVaultClient({ baseUrl: gw.baseUrl })
  const prepared = await sdk.prepareUpload(bytes)
  const { uploadTicket } = await sourcesClient(
    admin.headers,
  ).prepareDownloadUpload({
    jobId: task.jobId,
    leaseToken: task.leaseToken,
    sizeBytes: BigInt(bytes.byteLength),
    manifestHash: prepared.manifestHash,
  })
  const uploaded = await sdk.upload(prepared, {
    namespace: Namespace.CINEMA,
    filename: 'download.mp4',
    mimeType: 'video/mp4',
    ticket: uploadTicket,
  })
  return uploaded.id
}

// A distinct MP4 for a quality copy.
function copyBytes(n: number): Uint8Array {
  const bytes = mp4Bytes()
  bytes[bytes.length - 1] = 100 + n
  return bytes
}

// Uploads a quality copy with a copy ticket under the job's lease, as the copy queue does.
async function storeCopy(
  task: DownloadTask,
  kind: CopyKind,
  bytes: Uint8Array,
): Promise<string> {
  const sdk = new LumaVaultClient({ baseUrl: gw.baseUrl })
  const prepared = await sdk.prepareUpload(bytes)
  const { uploadTicket } = await sourcesClient(
    admin.headers,
  ).prepareDownloadUpload({
    jobId: task.jobId,
    leaseToken: task.leaseToken,
    sizeBytes: BigInt(bytes.byteLength),
    manifestHash: prepared.manifestHash,
    copyKind: kind,
  })
  const uploaded = await sdk.upload(prepared, {
    namespace: Namespace.CINEMA,
    filename: 'copy.mp4',
    mimeType: 'video/mp4',
    ticket: uploadTicket,
  })
  return uploaded.id
}

beforeAll(async () => {
  ;[database, gw] = await Promise.all([
    createTestDatabase(),
    startTestGateway(),
  ])
  const tmdb = {
    ...createTmdbClient({ apiKey: 'unused' }),
    async getMovie(id: number) {
      if (tmdbDown) {
        throw new TmdbError('unavailable', 'TMDB request failed')
      }
      return {
        tmdbId: id,
        title: id === MOVIE_TMDB_ID ? 'The Matrix' : 'Other Movie',
        overview: '',
        releaseYear: 1999,
        releaseDate: '1999-03-31',
        runtimeMinutes: 136,
        posterPath: null,
        backdropPath: null,
        originalLanguage: null,
      }
    },
    async getSeries(id: number) {
      return {
        tmdbId: id,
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
    async getSeason(id: number, seasonNumber: number) {
      return {
        tmdbSeriesId: id,
        seasonNumber,
        episodes: [1, 2].map((n) => ({
          tmdbId: seasonNumber * 100 + n,
          episodeNumber: n,
          title: `Episode ${n}`,
          overview: '',
          airDate: '2008-01-20',
          runtimeMinutes: 45,
          stillPath: null,
        })),
      }
    },
  }
  const modules = await loadModules()
  ctx = createTestContext(database, {
    env: { LUMAVAULT_GATEWAY_URL: gw.baseUrl },
    // Downloads in flight count toward the pool, as in production.
    apps: appDataHooks(modules),
    gateway: createStorageGateway({
      baseUrl: gw.baseUrl,
      serviceKey: TEST_ENV.LUMAVAULT_SERVICE_KEY,
    }),
    tmdb,
  })
  app = createApp(ctx, modules)

  admin = await signUp(ctx, 'downloader@example.com')
  await ctx.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, admin.id))
  viewer = await signUp(ctx, 'viewer@example.com')
}, 120_000)

afterAll(async () => {
  gw?.stop()
  await database?.drop()
})

beforeEach(async () => {
  tmdbDown = false
  await ctx.db.delete(cinemaReleaseHistory)
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaPendingReleases)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(cinemaTitleAudio)
})

describe('a fake downloader working a job', () => {
  it('claims, stores, and finishes a movie, which becomes playable', async () => {
    const jobId = await queueJob({})
    const client = sourcesClient(admin.headers)

    const task = await claim()
    expect(task.jobId).toBe(jobId)
    expect(task.mode).toBe(RequestMode.WHEN_READY)
    expect(task.location?.location).toEqual({
      case: 'httpsUrl',
      value: 'https://cdn.example.com/0.mp4',
    })
    expect(task.sizeBytes).toBe(1000n)

    const progress = await client.reportDownloadProgress({
      jobId,
      leaseToken: task.leaseToken,
      downloadedBytes: 500n,
      totalBytes: 1000n,
    })
    expect(progress.cancelled).toBe(false)
    expect(progress.leaseExpiresAt).toBeDefined()

    const objectId = await store(task)
    const { mediaFileId } = await client.finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      objectId,
      quality: storedQuality(),
    })

    const playable = await getPlayableMovieIdsByTmdbIds(ctx.db, [MOVIE_TMDB_ID])
    expect(playable.has(MOVIE_TMDB_ID)).toBe(true)
    const [file] = await ctx.db
      .select()
      .from(cinemaMediaFiles)
      .where(eq(cinemaMediaFiles.id, mediaFileId))
    expect(file?.objectId).toBe(objectId)
    expect(file?.movieId).toBe(playable.get(MOVIE_TMDB_ID))

    const [claimRow] = await ctx.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, objectId))
    expect(claimRow).toMatchObject({
      app: 'cinema',
      householdId: null,
      uploadedBy: null,
      reservationId: null,
    })

    const job = await jobRow(jobId)
    expect(job.status).toBe('ready')
    expect(job.mediaFileId).toBe(mediaFileId)

    // A retry after a lost reply gets the same file.
    const again = await client.finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      objectId,
      quality: storedQuality(),
    })
    expect(again.mediaFileId).toBe(mediaFileId)
  })

  it('adds a requested episode linked to its series', async () => {
    const jobId = await queueJob({ episode: [1, 2] })
    const task = await claim()
    const objectId = await store(task)
    const { mediaFileId } = await sourcesClient(
      admin.headers,
    ).finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      objectId,
      quality: storedQuality(),
    })

    const [row] = await ctx.db
      .select({ file: cinemaMediaFiles, episode: cinemaEpisodes })
      .from(cinemaMediaFiles)
      .innerJoin(
        cinemaEpisodes,
        eq(cinemaEpisodes.id, cinemaMediaFiles.episodeId),
      )
      .where(eq(cinemaMediaFiles.id, mediaFileId))
    expect(row?.episode).toMatchObject({ seasonNumber: 1, episodeNumber: 2 })
  })

  it('releases the new object and ends ready when the title already has a file', async () => {
    const [movie] = await ctx.db
      .insert(cinemaMovies)
      .values({ tmdbId: MOVIE_TMDB_ID, title: 'The Matrix', overview: '' })
      .returning()
    const existingObject = `obj-existing-${Date.now()}`
    await ctx.db
      .insert(iamObjectClaims)
      .values({ objectId: existingObject, app: 'cinema', bytes: 10n })
    const [existing] = await ctx.db
      .insert(cinemaMediaFiles)
      .values({
        objectId: existingObject,
        filename: 'old.mp4',
        container: 'mp4',
        movieId: movie!.id,
      })
      .returning()

    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    const res = await sourcesClient(admin.headers).finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      objectId,
      quality: storedQuality(),
    })

    expect(res.mediaFileId).toBe(existing!.id)
    expect(await ctx.gateway.stat(objectId)).toBeNull()
    // A hand upload never counts as downloaded, so the job keeps no file link.
    expect(await jobRow(jobId)).toMatchObject({
      status: 'ready',
      mediaFileId: null,
    })
  })

  it('refuses and removes an object committed 37 hours ago', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    const stat = ctx.gateway.stat.bind(ctx.gateway)
    const spy = vi.spyOn(ctx.gateway, 'stat').mockImplementation(async (id) => {
      const stored = await stat(id)
      return (
        stored && {
          ...stored,
          createdAt: new Date(Date.now() - 37 * 60 * 60 * 1000),
        }
      )
    })
    try {
      expect(
        await codeOf(
          sourcesClient(admin.headers).finishDownloadJob({
            jobId,
            leaseToken: task.leaseToken,
            objectId,
            quality: storedQuality(),
          }),
        ),
      ).toBe(Code.FailedPrecondition)
    } finally {
      spy.mockRestore()
    }
    expect(await ctx.gateway.stat(objectId)).toBeNull()
    expect((await jobRow(jobId)).status).toBe('downloading')
  })

  it('refuses a file that is not MP4 or MOV and removes it', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task, new Uint8Array(64).fill(7))
    expect(
      await codeOf(
        sourcesClient(admin.headers).finishDownloadJob({
          jobId,
          leaseToken: task.leaseToken,
          objectId,
          quality: storedQuality(),
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(await ctx.gateway.stat(objectId)).toBeNull()
    expect((await jobRow(jobId)).status).toBe('downloading')
  })

  // Distinct MP4 starts, so each HLS copy is its own object.
  function mp4Copy(n: number): Uint8Array {
    const bytes = mp4Bytes()
    bytes[bytes.length - 1] = n
    return bytes
  }

  it('stores a multi-audio file with its HLS copies, so the player can switch languages', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    const hlsVideoObjectId = await store(task, mp4Copy(1))
    const hindi = await store(task, mp4Copy(2))
    const tamil = await store(task, mp4Copy(3))
    const hindiFallback = await store(task, mp4Copy(4))

    const { mediaFileId } = await sourcesClient(
      admin.headers,
    ).finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      objectId,
      quality: storedQuality(),
      hlsVideoObjectId,
      audioTracks: [
        {
          streamIndex: 1,
          language: 'hi',
          label: 'Hindi',
          codec: 'eac3',
          channels: 6,
          isDefault: true,
          objectId: hindi,
          aacFallbackObjectId: hindiFallback,
        },
        {
          streamIndex: 2,
          language: 'ta',
          codec: 'aac',
          channels: 2,
          objectId: tamil,
        },
      ],
    })

    const [file] = await ctx.db
      .select()
      .from(cinemaMediaFiles)
      .where(eq(cinemaMediaFiles.id, mediaFileId))
    const variants = await ctx.db
      .select()
      .from(cinemaVideoVariants)
      .where(eq(cinemaVideoVariants.mediaFileId, mediaFileId))
    expect(variants.map((v) => v.objectId)).toEqual([hlsVideoObjectId])
    const claims = await ctx.db.select().from(iamObjectClaims)
    const tracks = await ctx.db
      .select()
      .from(cinemaAudioTracks)
      .where(eq(cinemaAudioTracks.mediaFileId, mediaFileId))
      .orderBy(cinemaAudioTracks.streamIndex)
    expect(
      tracks.map((track) => [
        track.codec,
        track.objectId,
        track.aacFallbackObjectId,
      ]),
    ).toEqual([
      ['eac3', hindi, hindiFallback],
      ['aac', tamil, null],
    ])
    for (const id of [
      objectId,
      hlsVideoObjectId,
      hindi,
      tamil,
      hindiFallback,
    ]) {
      expect(claims.find((row) => row.objectId === id)).toMatchObject({
        app: 'cinema',
        uploadedBy: null,
      })
    }

    const playback = await cinemaClient(admin.headers).getPlayback({
      target: { target: { case: 'movieId', value: file!.movieId! } },
      capabilities: { containers: ['mp4', 'hls'] },
    })
    expect(playback.sources.map((source) => source.mimeType)).toEqual([
      'application/vnd.apple.mpegurl',
      'video/mp4',
    ])
    expect(
      playback.audioTracks.map((track) => ({
        language: track.language,
        label: track.label,
        channels: track.channels,
        isDefault: track.isDefault,
      })),
    ).toEqual([
      { language: 'hi', label: 'Hindi', channels: 6, isDefault: true },
      { language: 'ta', label: '', channels: 2, isDefault: false },
    ])
  })

  it('stores a single-track file with its HLS copies as a variant', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    const hlsVideoObjectId = await store(task, mp4Copy(1))
    const english = await store(task, mp4Copy(2))
    const { mediaFileId } = await sourcesClient(
      admin.headers,
    ).finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      objectId,
      quality: storedQuality(),
      hlsVideoObjectId,
      audioTracks: [
        {
          streamIndex: 1,
          language: 'en',
          codec: 'aac',
          channels: 2,
          isDefault: true,
          objectId: english,
        },
      ],
    })

    const variants = await ctx.db
      .select()
      .from(cinemaVideoVariants)
      .where(eq(cinemaVideoVariants.mediaFileId, mediaFileId))
    expect(variants.map((v) => v.objectId)).toEqual([hlsVideoObjectId])
  })

  it('stores a file with no audio as an HLS video with no tracks', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    const hlsVideoObjectId = await store(task, mp4Copy(1))
    const { mediaFileId } = await sourcesClient(
      admin.headers,
    ).finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      objectId,
      quality: storedQuality(),
      hlsVideoObjectId,
    })

    const variants = await ctx.db
      .select()
      .from(cinemaVideoVariants)
      .where(eq(cinemaVideoVariants.mediaFileId, mediaFileId))
    expect(variants.map((v) => v.objectId)).toEqual([hlsVideoObjectId])
    expect(
      await ctx.db
        .select()
        .from(cinemaAudioTracks)
        .where(eq(cinemaAudioTracks.mediaFileId, mediaFileId)),
    ).toEqual([])
  })

  it('stores a file with no MP4 from its HLS pieces, which plays, downloads and keeps its name', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const hlsVideoObjectId = await store(task, mp4Copy(1))
    const english = await store(task, mp4Copy(2))
    const { mediaFileId } = await sourcesClient(
      admin.headers,
    ).finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      quality: storedQuality(),
      hlsVideoObjectId,
      filename: ' The.Matrix.1999.1080p.mp4 ',
      audioTracks: [
        {
          streamIndex: 1,
          language: 'en',
          codec: 'aac',
          channels: 2,
          isDefault: true,
          objectId: english,
        },
      ],
    })

    const [file] = await ctx.db
      .select()
      .from(cinemaMediaFiles)
      .where(eq(cinemaMediaFiles.id, mediaFileId))
    expect(file).toMatchObject({
      objectId: null,
      filename: 'The.Matrix.1999.1080p.mp4',
      container: 'mp4',
    })
    const claimed = (await ctx.db.select().from(iamObjectClaims)).map(
      (row) => row.objectId,
    )
    expect(claimed).toEqual(expect.arrayContaining([hlsVideoObjectId, english]))

    const target = {
      target: { case: 'movieId' as const, value: file!.movieId! },
    }
    const cinema = cinemaClient(admin.headers)
    const playback = await cinema.getPlayback({
      target,
      capabilities: { containers: ['mp4', 'hls'] },
    })
    expect(playback.sources.map((source) => source.mimeType)).toEqual([
      'application/vnd.apple.mpegurl',
    ])
    expect(await cinema.getPlaybackFile({ target })).toMatchObject({
      mediaFileId,
    })
    const evicted = (await getEvictionFiles(ctx.db, new Date(0))).find(
      (f) => f.mediaFileId === mediaFileId,
    )
    expect(evicted).toMatchObject({ objectId: null })

    // Removing it releases the objects it has and nothing else.
    expect(await removeMediaFile(ctx, mediaFileId)).toBe(true)
    const released = await ctx.db.select().from(iamObjectClaims)
    for (const id of [hlsVideoObjectId, english]) {
      expect(
        released.find((row) => row.objectId === id)?.releasedAt,
      ).not.toBeNull()
    }
  })

  it('refuses a finish with neither an MP4 nor an HLS video', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const err = await sourcesClient(admin.headers)
      .finishDownloadJob({
        jobId,
        leaseToken: task.leaseToken,
        quality: storedQuality(),
        filename: 'movie.mp4',
        audioTracks: [{ streamIndex: 1, codec: 'aac', channels: 2 }],
      })
      .catch((e: unknown) => ConnectError.from(e))
    expect(err).toMatchObject({
      code: Code.InvalidArgument,
      rawMessage: 'a finish needs object_id or hls_video_object_id',
    })
    expect((await jobRow(jobId)).status).toBe('downloading')
  })

  it('refuses a finish with no MP4 and no audio track, which could not play, and removes its HLS video', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const hlsVideoObjectId = await store(task, mp4Copy(1))
    const err = await sourcesClient(admin.headers)
      .finishDownloadJob({
        jobId,
        leaseToken: task.leaseToken,
        quality: storedQuality(),
        hlsVideoObjectId,
        filename: 'silent.mp4',
      })
      .catch((e: unknown) => ConnectError.from(e))
    expect(err).toMatchObject({
      code: Code.InvalidArgument,
      rawMessage: 'a finish with no object_id needs an audio track',
    })
    expect(await ctx.gateway.stat(hlsVideoObjectId)).toBeNull()
    expect((await jobRow(jobId)).status).toBe('downloading')
  })

  it('refuses a finish with no MP4 and no filename and removes its HLS pieces', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const hlsVideoObjectId = await store(task, mp4Copy(1))
    const english = await store(task, mp4Copy(2))
    const err = await sourcesClient(admin.headers)
      .finishDownloadJob({
        jobId,
        leaseToken: task.leaseToken,
        quality: storedQuality(),
        hlsVideoObjectId,
        audioTracks: [
          { streamIndex: 1, codec: 'aac', channels: 2, objectId: english },
        ],
      })
      .catch((e: unknown) => ConnectError.from(e))
    expect(err).toMatchObject({
      code: Code.InvalidArgument,
      rawMessage: 'filename is required when object_id is empty',
    })
    expect(await ctx.gateway.stat(hlsVideoObjectId)).toBeNull()
    expect(await ctx.gateway.stat(english)).toBeNull()
    expect((await jobRow(jobId)).status).toBe('downloading')
  })

  it('refuses a filename with a path separator or over 255 characters', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    for (const filename of [
      'dir/movie.mp4',
      'dir\\movie.mp4',
      `${'a'.repeat(256)}`,
    ]) {
      expect(
        await codeOf(
          sourcesClient(admin.headers).finishDownloadJob({
            jobId,
            leaseToken: task.leaseToken,
            // A fresh upload each time, since a refused finish removes its uploads.
            objectId: await store(task),
            quality: storedQuality(),
            filename,
          }),
        ),
      ).toBe(Code.InvalidArgument)
    }
  })

  it('stores a single-track file with its track and no HLS copies', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    const { mediaFileId } = await sourcesClient(
      admin.headers,
    ).finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      objectId,
      quality: storedQuality(),
      audioTracks: [
        { streamIndex: 1, language: 'en', codec: 'aac', channels: 2 },
      ],
    })

    const [file] = await ctx.db
      .select()
      .from(cinemaMediaFiles)
      .where(eq(cinemaMediaFiles.id, mediaFileId))
    expect(
      await ctx.db
        .select()
        .from(cinemaVideoVariants)
        .where(eq(cinemaVideoVariants.mediaFileId, mediaFileId)),
    ).toEqual([])
    const playback = await cinemaClient(admin.headers).getPlayback({
      target: { target: { case: 'movieId', value: file!.movieId! } },
      capabilities: { containers: ['mp4', 'hls'] },
    })
    expect(playback.sources.map((source) => source.mimeType)).toEqual([
      'video/mp4',
    ])
    expect(playback.audioTracks.map((track) => track.language)).toEqual(['en'])
  })

  it('refuses an AAC fallback without its audio copy and removes every upload', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    const hlsVideoObjectId = await store(task, mp4Copy(1))
    const english = await store(task, mp4Copy(2))
    const fallback = await store(task, mp4Copy(3))
    expect(
      await codeOf(
        sourcesClient(admin.headers).finishDownloadJob({
          jobId,
          leaseToken: task.leaseToken,
          objectId,
          quality: storedQuality(),
          hlsVideoObjectId,
          audioTracks: [
            { streamIndex: 1, channels: 2, objectId: english },
            { streamIndex: 2, channels: 6, aacFallbackObjectId: fallback },
          ],
        }),
      ),
    ).toBe(Code.InvalidArgument)
    for (const id of [objectId, hlsVideoObjectId, english, fallback]) {
      expect(await ctx.gateway.stat(id)).toBeNull()
    }
  })

  it('refuses an AAC fallback that repeats an audio copy and removes every upload', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    const hlsVideoObjectId = await store(task, mp4Copy(1))
    const english = await store(task, mp4Copy(2))
    expect(
      await codeOf(
        sourcesClient(admin.headers).finishDownloadJob({
          jobId,
          leaseToken: task.leaseToken,
          objectId,
          quality: storedQuality(),
          hlsVideoObjectId,
          audioTracks: [
            {
              streamIndex: 1,
              channels: 6,
              objectId: english,
              aacFallbackObjectId: english,
            },
          ],
        }),
      ),
    ).toBe(Code.InvalidArgument)
    for (const id of [objectId, hlsVideoObjectId, english]) {
      expect(await ctx.gateway.stat(id)).toBeNull()
    }
  })

  it('refuses HLS audio copies without the video copy and removes every upload', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    const hindi = await store(task, mp4Copy(2))
    expect(
      await codeOf(
        sourcesClient(admin.headers).finishDownloadJob({
          jobId,
          leaseToken: task.leaseToken,
          objectId,
          quality: storedQuality(),
          audioTracks: [
            { streamIndex: 1, channels: 2, objectId: hindi },
            { streamIndex: 2, channels: 2 },
          ],
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(await ctx.gateway.stat(objectId)).toBeNull()
    expect(await ctx.gateway.stat(hindi)).toBeNull()
    expect((await jobRow(jobId)).status).toBe('downloading')
  })

  it('removes the HLS copies with the file when the title already has one', async () => {
    const [movie] = await ctx.db
      .insert(cinemaMovies)
      .values({ tmdbId: MOVIE_TMDB_ID, title: 'The Matrix', overview: '' })
      .returning()
    const existingObject = `obj-existing-${Date.now()}`
    await ctx.db
      .insert(iamObjectClaims)
      .values({ objectId: existingObject, app: 'cinema', bytes: 10n })
    await ctx.db.insert(cinemaMediaFiles).values({
      objectId: existingObject,
      filename: 'old.mp4',
      container: 'mp4',
      movieId: movie!.id,
    })

    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    const hlsVideoObjectId = await store(task, mp4Copy(1))
    const copies = [
      await store(task, mp4Copy(2)),
      await store(task, mp4Copy(3)),
    ]
    await sourcesClient(admin.headers).finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      objectId,
      quality: storedQuality(),
      hlsVideoObjectId,
      audioTracks: copies.map((copy, i) => ({
        streamIndex: i + 1,
        channels: 2,
        objectId: copy,
      })),
    })

    for (const id of [objectId, hlsVideoObjectId, ...copies]) {
      expect(await ctx.gateway.stat(id)).toBeNull()
    }
  })

  it('hands out the highest-priority job that has candidates', async () => {
    await queueJob({ tmdbMovieId: OTHER_MOVIE_TMDB_ID, priority: 'low' })
    await queueJob({ episode: [1, 1], priority: 'high', candidates: null })
    const medium = await queueJob({ priority: 'medium' })

    expect((await claim()).jobId).toBe(medium)
    expect((await claim()).target?.target).toEqual({
      case: 'tmdbMovieId',
      value: OTHER_MOVIE_TMDB_ID,
    })
    const res = await sourcesClient(admin.headers).claimDownloadJob({})
    expect(res.task).toBeUndefined()
  })

  it('sends the title original language with the task, empty and unchecked when unknown', async () => {
    const hindi = await queueJob({ priority: 'high', originalLanguage: 'hi' })
    await queueJob({ tmdbMovieId: OTHER_MOVIE_TMDB_ID, priority: 'low' })

    const first = await claim()
    expect(first.jobId).toBe(hindi)
    expect(first).toMatchObject({ audioLanguage: 'hi', checkAudio: true })
    expect(await claim()).toMatchObject({
      audioLanguage: '',
      checkAudio: false,
    })
  })

  it('sends the chosen audio language over the original one', async () => {
    await queueJob({ originalLanguage: 'ja', audioLanguage: 'hi' })

    expect(await claim()).toMatchObject({
      audioLanguage: 'hi',
      checkAudio: true,
    })
  })

  it('sends the audio check off once the job turned it off', async () => {
    await queueJob({ originalLanguage: 'ja', audioCheck: false })

    expect(await claim()).toMatchObject({
      audioLanguage: 'ja',
      checkAudio: false,
    })
  })

  it('ends the lease with no next task once every candidate lacked the audio', async () => {
    const jobId = await queueJob({ originalLanguage: 'ja' })
    let task: DownloadTask | undefined = await claim()
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await sourcesClient(admin.headers).failDownloadJob({
        jobId,
        leaseToken: task!.leaseToken,
        error: 'no Japanese audio track',
        step: DownloadStep.DOWNLOADING,
        kind: DownloadFailureKind.WRONG_AUDIO,
      })
      task = res.next
    }

    expect(task).toBeUndefined()
    expect(await jobRow(jobId)).toMatchObject({
      status: 'queued',
      leaseToken: null,
      candidates: null,
      audioLanguage: 'en',
    })
  })

  it('never deletes an object that is already claimed when finishing fails', async () => {
    const firstJob = await queueJob({})
    const first = await claim()
    const objectId = await store(first)
    await sourcesClient(admin.headers).finishDownloadJob({
      jobId: firstJob,
      leaseToken: first.leaseToken,
      objectId,
      quality: storedQuality(),
    })

    const secondJob = await queueJob({ tmdbMovieId: OTHER_MOVIE_TMDB_ID })
    const second = await claim()
    expect(
      await codeOf(
        sourcesClient(admin.headers).finishDownloadJob({
          jobId: secondJob,
          leaseToken: second.leaseToken,
          objectId,
          quality: storedQuality(),
        }),
      ),
    ).toBe(Code.AlreadyExists)
    expect(await ctx.gateway.stat(objectId)).not.toBeNull()
    expect((await jobRow(secondJob)).status).toBe('downloading')
  })
})

describe('finishing after a passing error', () => {
  it('keeps the upload through a TMDB outage, so the retry adds the file', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    const finish = () =>
      sourcesClient(admin.headers).finishDownloadJob({
        jobId,
        leaseToken: task.leaseToken,
        objectId,
        quality: storedQuality(),
      })

    tmdbDown = true
    expect(await codeOf(finish())).toBe(Code.Unavailable)
    expect(await ctx.gateway.stat(objectId)).not.toBeNull()
    expect((await jobRow(jobId)).status).toBe('downloading')

    tmdbDown = false
    const res = await finish()
    expect(await jobRow(jobId)).toMatchObject({
      status: 'ready',
      mediaFileId: res.mediaFileId,
    })
  })

  it('answers Unavailable and keeps the upload when Postgres drops mid-finish', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    const finish = () =>
      sourcesClient(admin.headers).finishDownloadJob({
        jobId,
        leaseToken: task.leaseToken,
        objectId,
        quality: storedQuality(),
      })

    const spy = vi.spyOn(ctx.db, 'transaction').mockRejectedValueOnce(
      new Error('Failed query', {
        cause: Object.assign(new Error('terminating connection'), {
          code: '57P01',
        }),
      }),
    )
    try {
      expect(await codeOf(finish())).toBe(Code.Unavailable)
    } finally {
      spy.mockRestore()
    }
    expect(await ctx.gateway.stat(objectId)).not.toBeNull()

    const res = await finish()
    expect(res.mediaFileId).not.toBe('')
    expect((await jobRow(jobId)).status).toBe('ready')
  })

  it('answers a repeated duplicate finish with the same file', async () => {
    const [movie] = await ctx.db
      .insert(cinemaMovies)
      .values({ tmdbId: MOVIE_TMDB_ID, title: 'The Matrix', overview: '' })
      .returning()
    const existingObject = `obj-existing-${Date.now()}`
    await ctx.db
      .insert(iamObjectClaims)
      .values({ objectId: existingObject, app: 'cinema', bytes: 10n })
    const [existing] = await ctx.db
      .insert(cinemaMediaFiles)
      .values({
        objectId: existingObject,
        filename: 'old.mp4',
        container: 'mp4',
        movieId: movie!.id,
      })
      .returning()

    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    const finish = () =>
      sourcesClient(admin.headers).finishDownloadJob({
        jobId,
        leaseToken: task.leaseToken,
        objectId,
        quality: storedQuality(),
      })

    expect((await finish()).mediaFileId).toBe(existing!.id)
    expect((await finish()).mediaFileId).toBe(existing!.id)
  })
})

describe('swapping in an upgraded copy', () => {
  // A downloaded 1080p copy of the movie with a demuxed HLS video, one subtitle, and one
  // extracted audio rendition, as the upgrade worker finds it. Each object is claimed but needs
  // no bytes on the Gateway.
  async function storedCopy(options: {
    addedAt: Date
    quality?: 'none' | '1080p'
    // False for a copy stored only as HLS pieces.
    mp4?: boolean
  }) {
    const [movie] = await ctx.db
      .insert(cinemaMovies)
      .values({ tmdbId: MOVIE_TMDB_ID, title: 'The Matrix', overview: '' })
      .returning()
    const suffix = `${Date.now()}-${Math.random()}`
    const objects = {
      video: `obj-old-video-${suffix}`,
      hls: `obj-old-hls-${suffix}`,
      subtitle: `obj-old-sub-${suffix}`,
      audio: `obj-old-audio-${suffix}`,
      fallback: `obj-old-fallback-${suffix}`,
    }
    await ctx.db.insert(iamObjectClaims).values([
      { objectId: objects.video, app: 'cinema', bytes: 5000n },
      { objectId: objects.hls, app: 'cinema', bytes: 4000n },
      { objectId: objects.subtitle, app: 'cinema', bytes: 10n },
      { objectId: objects.audio, app: 'cinema', bytes: 20n },
      { objectId: objects.fallback, app: 'cinema', bytes: 15n },
    ])
    const [file] = await ctx.db
      .insert(cinemaMediaFiles)
      .values({
        objectId: options.mp4 === false ? null : objects.video,
        filename: 'old.mp4',
        container: 'mp4',
        movieId: movie!.id,
        addedAt: options.addedAt,
        ...(options.quality === 'none'
          ? {}
          : {
              height: 1080,
              videoCodec: 'h264' as const,
              durationMs: 8_160_000n,
              matchedPreset: '1080p' as const,
            }),
      })
      .returning()
    await ctx.db
      .insert(cinemaVideoVariants)
      .values({ mediaFileId: file!.id, objectId: objects.hls })
    // Extracted from the download, so a replace releases it with the rest of the old copy.
    await ctx.db.insert(cinemaSubtitleTracks).values({
      mediaFileId: file!.id,
      objectId: objects.subtitle,
      language: 'en',
      source: 'download',
    })
    await ctx.db.insert(cinemaAudioTracks).values({
      mediaFileId: file!.id,
      streamIndex: 1,
      objectId: objects.audio,
      aacFallbackObjectId: objects.fallback,
    })
    if (options.mp4 === false) {
      // The video object is never linked, so only the HLS pieces belong to the file.
      const { video: _unlinked, ...owned } = objects
      return { movie: movie!, file: file!, objects: owned }
    }
    return { movie: movie!, file: file!, objects }
  }

  async function finishWith(
    quality: QualityPreset,
    options: {
      kind?: 'redownload'
      durationMs?: bigint
      hlsOnly?: boolean
    } = {},
  ) {
    const jobId = await queueJob({ kind: options.kind })
    const task = await claim()
    const objectId = await store(task)
    // An HLS-only copy uploads its MP4 bytes as the HLS video and one AAC track.
    const hls = options.hlsOnly
      ? {
          objectId: '',
          hlsVideoObjectId: objectId,
          filename: 'new.mp4',
          audioTracks: [
            {
              streamIndex: 1,
              codec: 'aac',
              channels: 2,
              isDefault: true,
              objectId: await store(
                task,
                new Uint8Array(mp4Bytes()).fill(9, 60),
              ),
            },
          ],
        }
      : { objectId, audioTracks: audioTracks(['']) }
    const res = await sourcesClient(admin.headers).finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      ...hls,
      quality: {
        ...storedQuality(quality),
        ...(options.durationMs === undefined
          ? {}
          : { durationMs: options.durationMs }),
      },
      conversionRuleVersion: 1,
    })
    return { jobId, objectId, mediaFileId: res.mediaFileId }
  }

  // Claims a re-download, uploads its copy, and tries to finish it with the given probe.
  async function tryRedownload(quality: QualityPreset, durationMs?: bigint) {
    const jobId = await queueJob({ kind: 'redownload' })
    const task = await claim()
    const objectId = await store(task)
    const code = await codeOf(
      sourcesClient(admin.headers).finishDownloadJob({
        jobId,
        leaseToken: task.leaseToken,
        objectId,
        audioTracks: audioTracks(['']),
        quality: {
          ...storedQuality(quality),
          ...(durationMs === undefined ? {} : { durationMs }),
        },
      }),
    )
    return { jobId, task, objectId, code }
  }

  describe('finishing a re-download', () => {
    it('replaces the file at the same preset, keeping its plays and hand-added subtitles', async () => {
      const old = await storedCopy({ addedAt: new Date() })
      await ctx.db
        .update(cinemaMediaFiles)
        .set({ backfillState: 'queued', backfillReason: 'missing_copies' })
        .where(eq(cinemaMediaFiles.id, old.file.id))
      await ctx.db.insert(cinemaPlaybackEvents).values({
        userId: viewer.id,
        movieId: old.movie.id,
        mediaFileId: old.file.id,
        kind: 'playback',
      })
      const handObject = `obj-hand-sub-${Date.now()}`
      await ctx.db
        .insert(iamObjectClaims)
        .values({ objectId: handObject, app: 'cinema', bytes: 12n })
      const [hand] = await ctx.db
        .insert(cinemaSubtitleTracks)
        .values({
          mediaFileId: old.file.id,
          objectId: handObject,
          language: 'fr',
          source: 'manual',
        })
        .returning()

      // Two minutes longer is still the same cut.
      const swapped = await finishWith(QualityPreset.QUALITY_PRESET_1080P, {
        kind: 'redownload',
        durationMs: 8_160_000n + 120_000n,
      })

      expect(swapped.mediaFileId).not.toBe(old.file.id)
      expect(await jobRow(swapped.jobId)).toMatchObject({
        status: 'ready',
        mediaFileId: swapped.mediaFileId,
      })
      // The new file records the rule it was made with, that it is a re-download, and why.
      const [file] = await ctx.db
        .select()
        .from(cinemaMediaFiles)
        .where(eq(cinemaMediaFiles.id, swapped.mediaFileId))
      expect(file).toMatchObject({
        conversionRuleVersion: 1,
        backfillState: 'done',
        backfillReason: 'missing_copies',
      })

      const evictionFile = (await getEvictionFiles(ctx.db, new Date(0))).find(
        (f) => f.mediaFileId === swapped.mediaFileId,
      )
      expect(evictionFile?.playback).toMatchObject({ plays: 1, viewers: 1 })

      const { tracks } = await cinemaClient(admin.headers).listSubtitleTracks({
        mediaFileId: swapped.mediaFileId,
      })
      expect(tracks.map((t) => t.id)).toEqual([hand!.id])
      expect(new URL(tracks[0]!.url).pathname).toBe(`/v1/stream/${handObject}`)

      // The hand-added subtitle stays; the extracted one goes with the old copy.
      const pending = (await ctx.db.select().from(cinemaPendingReleases)).map(
        (row) => row.objectId,
      )
      expect(pending.sort()).toEqual(Object.values(old.objects).sort())
    })

    it('replaces a file stored with no MP4 by a copy with no MP4', async () => {
      const old = await storedCopy({ addedAt: new Date(), mp4: false })

      const swapped = await finishWith(QualityPreset.QUALITY_PRESET_1080P, {
        kind: 'redownload',
        hlsOnly: true,
      })

      expect(await jobRow(swapped.jobId)).toMatchObject({
        status: 'ready',
        mediaFileId: swapped.mediaFileId,
      })
      const [file] = await ctx.db
        .select()
        .from(cinemaMediaFiles)
        .where(eq(cinemaMediaFiles.movieId, old.movie.id))
      expect(file).toMatchObject({
        id: swapped.mediaFileId,
        objectId: null,
        filename: 'new.mp4',
      })
      const pending = (await ctx.db.select().from(cinemaPendingReleases)).map(
        (row) => row.objectId,
      )
      expect(pending.sort()).toEqual(Object.values(old.objects).sort())
    })

    it('refuses a copy below the stored preset and keeps the stored file', async () => {
      const old = await storedCopy({ addedAt: new Date() })
      const tried = await tryRedownload(QualityPreset.QUALITY_PRESET_720P)

      expect(tried.code).toBe(Code.InvalidArgument)
      expect(await ctx.gateway.stat(tried.objectId)).toBeNull()
      expect(await jobRow(tried.jobId)).toMatchObject({
        status: 'downloading',
        attempts: 0,
      })
      const [file] = await ctx.db
        .select()
        .from(cinemaMediaFiles)
        .where(eq(cinemaMediaFiles.movieId, old.movie.id))
      expect(file!.id).toBe(old.file.id)

      // The downloader then fails the candidate and is handed the next one.
      const failed = await sourcesClient(admin.headers).failDownloadJob({
        jobId: tried.jobId,
        leaseToken: tried.task.leaseToken,
        error: 'refused',
        kind: DownloadFailureKind.RELEASE,
      })
      expect(failed.next?.location?.location.value).toBe(
        'https://cdn.example.com/1.mp4',
      )
    })

    it('refuses a copy whose runtime is 3 minutes off', async () => {
      const old = await storedCopy({ addedAt: new Date() })
      const tried = await tryRedownload(
        QualityPreset.QUALITY_PRESET_4K,
        8_160_000n - 180_000n,
      )

      expect(tried.code).toBe(Code.InvalidArgument)
      expect(await ctx.gateway.stat(tried.objectId)).toBeNull()
      expect((await jobRow(tried.jobId)).status).toBe('downloading')
      expect(await ctx.db.select().from(cinemaPendingReleases)).toHaveLength(0)
      const files = await ctx.db
        .select()
        .from(cinemaMediaFiles)
        .where(eq(cinemaMediaFiles.movieId, old.movie.id))
      expect(files.map((f) => f.id)).toEqual([old.file.id])
    })

    it('aims a hand upload at the upgrade preset, with no runtime to compare', async () => {
      await ctx.db
        .insert(cinemaQualitySettings)
        .values({ upgradePreset: '4k' })
        .onConflictDoUpdate({
          target: cinemaQualitySettings.id,
          set: { upgradePreset: '4k' },
        })
      const old = await storedCopy({ addedAt: new Date(), quality: 'none' })

      const below = await tryRedownload(QualityPreset.QUALITY_PRESET_1080P)
      expect(below.code).toBe(Code.InvalidArgument)
      await ctx.db
        .update(cinemaDownloadJobs)
        .set({ status: 'cancelled' })
        .where(eq(cinemaDownloadJobs.id, below.jobId))

      const swapped = await finishWith(QualityPreset.QUALITY_PRESET_4K, {
        kind: 'redownload',
        durationMs: 1_000n,
      })
      expect(swapped.mediaFileId).not.toBe(old.file.id)
      expect((await jobRow(swapped.jobId)).mediaFileId).toBe(
        swapped.mediaFileId,
      )
    })

    it('ends unavailable and keeps nothing when the title has no file left', async () => {
      const tried = await tryRedownload(QualityPreset.QUALITY_PRESET_4K)

      expect(tried.code).toBe(Code.FailedPrecondition)
      expect(await ctx.gateway.stat(tried.objectId)).toBeNull()
      expect(await jobRow(tried.jobId)).toMatchObject({
        status: 'unavailable',
        mediaFileId: null,
        error: 'the stored file is gone',
      })
      expect(await ctx.db.select().from(cinemaMediaFiles)).toHaveLength(0)
    })

    it('never brings back a file removed while its re-download runs', async () => {
      const old = await storedCopy({ addedAt: new Date() })
      const jobId = await queueJob({ kind: 'redownload' })
      const task = await claim()
      const objectId = await store(task)

      await cinemaClient(admin.headers).deleteMediaFiles({
        mediaFileIds: [old.file.id],
      })
      expect((await jobRow(jobId)).status).toBe('cancelled')

      expect(
        await codeOf(
          sourcesClient(admin.headers).finishDownloadJob({
            jobId,
            leaseToken: task.leaseToken,
            objectId,
            quality: storedQuality(QualityPreset.QUALITY_PRESET_4K),
          }),
        ),
      ).toBe(Code.FailedPrecondition)
      expect(await ctx.gateway.stat(objectId)).toBeNull()
      expect(
        await ctx.db
          .select()
          .from(cinemaMediaFiles)
          .where(eq(cinemaMediaFiles.movieId, old.movie.id)),
      ).toHaveLength(0)
    })
  })

  it('makes the better copy the title file and holds the old objects until their links expire', async () => {
    const addedAt = new Date('2026-01-01T00:00:00Z')
    const old = await storedCopy({ addedAt })
    // Added later, so it leads Recently added before and after the swap.
    const [newer] = await ctx.db
      .insert(cinemaMovies)
      .values({ tmdbId: OTHER_MOVIE_TMDB_ID, title: 'Other', overview: '' })
      .returning()
    const newerObject = `obj-newer-${Date.now()}`
    await ctx.db
      .insert(iamObjectClaims)
      .values({ objectId: newerObject, app: 'cinema', bytes: 1n })
    await ctx.db.insert(cinemaMediaFiles).values({
      objectId: newerObject,
      filename: 'newer.mp4',
      container: 'mp4',
      movieId: newer!.id,
      addedAt: new Date('2026-02-01T00:00:00Z'),
    })
    const recentBefore = await getRecentlyAddedMovies(ctx.db, {
      userId: admin.id,
      limit: 10,
    })

    const before = Date.now()
    const swapped = await finishWith(QualityPreset.QUALITY_PRESET_4K)

    const [file] = await ctx.db
      .select()
      .from(cinemaMediaFiles)
      .where(eq(cinemaMediaFiles.id, swapped.mediaFileId))
    expect(file).toMatchObject({
      objectId: swapped.objectId,
      movieId: old.movie.id,
      height: 2160,
      videoCodec: 'h264',
      durationMs: 8_160_000n,
      matchedPreset: '4k',
      addedAt,
      conversionRuleVersion: 1,
      backfillState: null,
    })
    expect(await jobRow(swapped.jobId)).toMatchObject({
      status: 'ready',
      mediaFileId: swapped.mediaFileId,
    })

    const playback = await cinemaClient(admin.headers).getPlayback({
      target: { target: { case: 'movieId', value: old.movie.id } },
    })
    expect(new URL(playback.sources[0]!.url).pathname).toBe(
      `/v1/stream/${swapped.objectId}`,
    )

    // The old copy and its subtitle are gone from the library, but their objects stay claimed
    // and are listed for release once every link handed out for them has expired.
    const oldRows = await ctx.db
      .select()
      .from(cinemaMediaFiles)
      .where(eq(cinemaMediaFiles.id, old.file.id))
    expect(oldRows).toHaveLength(0)
    const pending = await ctx.db.select().from(cinemaPendingReleases)
    expect(pending.map((row) => row.objectId).sort()).toEqual(
      Object.values(old.objects).sort(),
    )
    for (const row of pending) {
      expect(row.releaseAt.getTime()).toBeGreaterThanOrEqual(
        before + REPLACED_COPY_RELEASE_DELAY_MS,
      )
      expect(row.releaseAt.getTime()).toBeLessThanOrEqual(
        Date.now() + REPLACED_COPY_RELEASE_DELAY_MS,
      )
    }
    const claims = await ctx.db.select().from(iamObjectClaims)
    const claimed = new Set(claims.map((row) => row.objectId))
    for (const objectId of Object.values(old.objects)) {
      expect(claimed.has(objectId)).toBe(true)
    }

    // Pending objects still count toward the library's usage.
    const storage = await getCinemaLibraryStorage(ctx)
    const oldBytes = 5000n + 4000n + 10n + 20n
    expect(storage.storedBytes).toBeGreaterThanOrEqual(oldBytes)

    const recentAfter = await getRecentlyAddedMovies(ctx.db, {
      userId: admin.id,
      limit: 10,
    })
    expect(recentAfter.map((m) => m.id)).toEqual(recentBefore.map((m) => m.id))
  })

  it('upgrades a file stored with no MP4, releasing only the objects it had', async () => {
    const old = await storedCopy({ addedAt: new Date(), mp4: false })

    const swapped = await finishWith(QualityPreset.QUALITY_PRESET_4K, {
      hlsOnly: true,
    })

    const [file] = await ctx.db
      .select()
      .from(cinemaMediaFiles)
      .where(eq(cinemaMediaFiles.movieId, old.movie.id))
    expect(file).toMatchObject({
      id: swapped.mediaFileId,
      objectId: null,
      matchedPreset: '4k',
    })
    const pending = (await ctx.db.select().from(cinemaPendingReleases)).map(
      (row) => row.objectId,
    )
    expect(pending.sort()).toEqual(Object.values(old.objects).sort())
  })

  it("keeps the title's plays on an upgrade but releases its hand-added subtitles", async () => {
    const old = await storedCopy({ addedAt: new Date() })
    await ctx.db.insert(cinemaPlaybackEvents).values({
      userId: viewer.id,
      movieId: old.movie.id,
      mediaFileId: old.file.id,
      kind: 'playback',
    })
    const handObject = `obj-hand-sub-${Date.now()}`
    await ctx.db
      .insert(iamObjectClaims)
      .values({ objectId: handObject, app: 'cinema', bytes: 12n })
    await ctx.db.insert(cinemaSubtitleTracks).values({
      mediaFileId: old.file.id,
      objectId: handObject,
      source: 'manual',
    })

    const swapped = await finishWith(QualityPreset.QUALITY_PRESET_4K)

    const evictionFile = (await getEvictionFiles(ctx.db, new Date(0))).find(
      (f) => f.mediaFileId === swapped.mediaFileId,
    )
    expect(evictionFile?.playback.plays).toBe(1)
    const pending = (await ctx.db.select().from(cinemaPendingReleases)).map(
      (row) => row.objectId,
    )
    expect(pending).toContain(handObject)
  })

  it('keeps the stored copy when the new one is not a higher preset', async () => {
    const old = await storedCopy({ addedAt: new Date() })
    const same = await finishWith(QualityPreset.QUALITY_PRESET_1080P)

    expect(same.mediaFileId).toBe(old.file.id)
    expect(await ctx.gateway.stat(same.objectId)).toBeNull()
    expect((await jobRow(same.jobId)).mediaFileId).toBeNull()
    expect(await ctx.db.select().from(cinemaPendingReleases)).toHaveLength(0)
  })

  it('never replaces a hand upload', async () => {
    const old = await storedCopy({ addedAt: new Date(), quality: 'none' })
    const better = await finishWith(QualityPreset.QUALITY_PRESET_4K)

    expect(better.mediaFileId).toBe(old.file.id)
    expect(await ctx.gateway.stat(better.objectId)).toBeNull()
    expect((await jobRow(better.jobId)).mediaFileId).toBeNull()
  })

  it('refuses a finish without the probed quality and removes the upload', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    expect(
      await codeOf(
        sourcesClient(admin.headers).finishDownloadJob({
          jobId,
          leaseToken: task.leaseToken,
          objectId,
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(await ctx.gateway.stat(objectId)).toBeNull()
    expect((await jobRow(jobId)).status).toBe('downloading')
  })

  describe("keeping the title's audio", () => {
    // Finishes an episode of a Japanese show with one track per language tag.
    async function finishEpisode(
      kind: 'request' | 'upgrade' | 'redownload',
      quality: QualityPreset,
      languages: string[],
    ) {
      const jobId = await queueJob({
        episode: [1, 1],
        kind,
        originalLanguage: 'ja',
      })
      const task = await claim()
      const objectId = await store(task)
      const finish = sourcesClient(admin.headers).finishDownloadJob({
        jobId,
        leaseToken: task.leaseToken,
        objectId,
        quality: storedQuality(quality),
        audioTracks: audioTracks(languages),
      })
      return { jobId, objectId, finish }
    }

    async function storeEpisode(languages: string[]): Promise<string> {
      const { finish } = await finishEpisode(
        'request',
        QualityPreset.QUALITY_PRESET_1080P,
        languages,
      )
      return (await finish).mediaFileId
    }

    it.each([
      ['an English-only 4K release', ['ja'], ['en']],
      ['a Japanese-only 4K release', ['ja', 'en'], ['ja']],
      ['an untagged 4K release', ['ja'], ['']],
    ])('keeps the 1080p copy over %s', async (_release, stored, offered) => {
      const storedId = await storeEpisode(stored)
      const before = await ctx.db.select().from(cinemaReleaseHistory)

      const { jobId, objectId, finish } = await finishEpisode(
        'upgrade',
        QualityPreset.QUALITY_PRESET_4K,
        offered,
      )

      expect(await finish).toMatchObject({
        mediaFileId: storedId,
        duplicate: true,
      })
      expect(await jobRow(jobId)).toMatchObject({
        status: 'ready',
        mediaFileId: null,
      })
      expect(await ctx.gateway.stat(objectId)).toBeNull()
      expect(await ctx.db.select().from(cinemaPendingReleases)).toEqual([])
      // The release is marked neither good nor bad.
      expect(await ctx.db.select().from(cinemaReleaseHistory)).toEqual(before)
    })

    it('takes a 4K release that has both languages', async () => {
      const storedId = await storeEpisode(['ja', 'en'])
      const { finish } = await finishEpisode(
        'upgrade',
        QualityPreset.QUALITY_PRESET_4K,
        ['en', 'ja'],
      )
      const res = await finish
      expect(res.duplicate).toBe(false)
      expect(res.mediaFileId).not.toBe(storedId)
    })

    it("checks for the show's saved language, not the original one", async () => {
      const storedId = await storeEpisode(['ja'])
      await createTitleAudioIfNone(
        ctx.db,
        { kind: 'series', tmdbId: SERIES_TMDB_ID },
        'hi',
      )
      const { finish } = await finishEpisode(
        'upgrade',
        QualityPreset.QUALITY_PRESET_4K,
        ['ja'],
      )
      expect(await finish).toMatchObject({
        mediaFileId: storedId,
        duplicate: true,
      })
    })

    it.each([
      ['the main audio', ['ja'], ['en'], 'ja audio'],
      ['the second language', ['ja', 'en'], ['ja'], 'en audio'],
    ])(
      'ends a re-download without %s and marks nothing bad',
      async (_missing, stored, offered, reason) => {
        const storedId = await storeEpisode(stored)
        const before = await ctx.db.select().from(cinemaReleaseHistory)
        const { jobId, objectId, finish } = await finishEpisode(
          'redownload',
          QualityPreset.QUALITY_PRESET_1080P,
          offered,
        )
        expect(await codeOf(finish)).toBe(Code.FailedPrecondition)
        expect(await ctx.gateway.stat(objectId)).toBeNull()
        expect(await jobRow(jobId)).toMatchObject({
          status: 'unavailable',
          mediaFileId: null,
          error: expect.stringContaining(reason),
        })
        expect(await ctx.db.select().from(cinemaReleaseHistory)).toEqual(before)
        const files = await ctx.db.select().from(cinemaMediaFiles)
        expect(files.map((f) => f.id)).toEqual([storedId])
      },
    )
  })

  describe('replacing a copy that lacks a language', () => {
    const PACK: StoredCandidate = {
      sourceId: '00000000-0000-4000-8000-000000000001',
      sourceName: 'Test Source',
      streamTitle: 'Dual Audio pack',
      transport: 'bittorrent',
      infoHash: 'a'.repeat(40),
      trackers: [],
      sizeBytes: 2_000_000,
      packScope: 'season',
    }
    const SPARE = { ...PACK, infoHash: 'b'.repeat(40) }

    // Stores an episode of a Japanese show, then starts a re-download of it from PACK.
    async function startReplacement(
      stored: string[],
      preset = QualityPreset.QUALITY_PRESET_4K,
    ) {
      await queueJob({ episode: [1, 1], originalLanguage: 'ja' })
      const first = await claim()
      const { mediaFileId } = await sourcesClient(
        admin.headers,
      ).finishDownloadJob({
        jobId: first.jobId,
        leaseToken: first.leaseToken,
        objectId: await store(first),
        quality: storedQuality(preset),
        audioTracks: audioTracks(stored),
      })
      const jobId = await queueJob({
        episode: [1, 1],
        kind: 'redownload',
        redownloadReason: 'missing_audio',
        originalLanguage: 'ja',
        candidates: [PACK, SPARE],
      })
      const task = await claim()
      expect(task.jobId).toBe(jobId)
      return { storedId: mediaFileId, jobId, task }
    }

    async function finish(
      task: DownloadTask,
      languages: string[],
      preset = QualityPreset.QUALITY_PRESET_1080P,
    ) {
      return sourcesClient(admin.headers).finishDownloadJob({
        jobId: task.jobId,
        leaseToken: task.leaseToken,
        objectId: await store(task, copyBytes(1)),
        quality: storedQuality(preset),
        audioTracks: audioTracks(languages),
      })
    }

    async function lacked() {
      const rows = await ctx.db.select().from(cinemaReleaseHistory)
      return rows.map((r) => [
        r.infoHash[0],
        r.seasonNumber,
        r.status,
        [...r.missingAudio].sort(),
      ])
    }

    it('takes a lower-quality copy that adds the language', async () => {
      const { storedId, jobId, task } = await startReplacement(['ja'])
      const res = await finish(task, ['ja', 'en'])
      expect(res.duplicate).toBe(false)
      expect(res.mediaFileId).not.toBe(storedId)
      expect(await jobRow(jobId)).toMatchObject({
        status: 'ready',
        mediaFileId: res.mediaFileId,
      })
      expect(await lacked()).toEqual([['a', 1, 'good', []]])
    })

    it('refuses a copy below 1080p and moves on', async () => {
      const { task } = await startReplacement(['ja'])
      expect(
        await codeOf(
          finish(task, ['ja', 'en'], QualityPreset.QUALITY_PRESET_720P),
        ),
      ).toBe(Code.InvalidArgument)
    })

    it.each([
      ['lacks it after all', ['ja'], ['en']],
      ['has an untagged track instead', ['ja', ''], ['en']],
      ['swaps the languages', ['en'], ['ja']],
    ])(
      'keeps the stored copy when the new one %s, and remembers the release for the season',
      async (_case, languages, missing) => {
        const { storedId, jobId, task } = await startReplacement(['ja'])
        const waiting = await queueJob({
          episode: [1, 2],
          kind: 'redownload',
          redownloadReason: 'missing_audio',
          candidates: [PACK, SPARE],
        })
        const request = await queueJob({
          episode: [1, 3],
          candidates: [PACK, SPARE],
        })

        expect(await codeOf(finish(task, languages))).toBe(
          Code.FailedPrecondition,
        )

        expect((await jobRow(jobId)).status).toBe('unavailable')
        expect(await lacked()).toEqual([['a', 1, null, missing]])
        const files = await ctx.db.select().from(cinemaMediaFiles)
        expect(files.map((f) => f.id)).toEqual([storedId])
        // Only episodes waiting for a language drop the release.
        expect((await jobRow(waiting)).candidates).toEqual([SPARE])
        expect((await jobRow(request)).candidates).toEqual([PACK, SPARE])
      },
    )

    it('remembers a release the downloader dropped for its audio', async () => {
      const { task } = await startReplacement(['en'])
      await sourcesClient(admin.headers).failDownloadJob({
        jobId: task.jobId,
        leaseToken: task.leaseToken,
        error: 'no ja audio',
        kind: DownloadFailureKind.WRONG_AUDIO,
      })
      expect(await lacked()).toEqual([['a', 1, null, ['ja']]])
    })

    it('blames no release when a Play now race ends without a winner', async () => {
      await queueJob({
        episode: [1, 1],
        mode: 'asap',
        originalLanguage: 'ja',
        candidates: [PACK, SPARE],
      })
      const task = await claim()
      await sourcesClient(admin.headers).failDownloadJob({
        jobId: task.jobId,
        leaseToken: task.leaseToken,
        error: 'no ja audio',
        kind: DownloadFailureKind.WRONG_AUDIO,
      })
      expect(await lacked()).toEqual([])
    })

    it('remembers the second language a first download lacks', async () => {
      await queueJob({
        episode: [1, 1],
        originalLanguage: 'ja',
        candidates: [PACK],
      })
      await finish(await claim(), ['ja'])
      expect(await lacked()).toEqual([['a', 1, 'good', ['en']]])
    })

    it('does not judge an untagged track of a first download', async () => {
      await queueJob({
        episode: [1, 1],
        originalLanguage: 'ja',
        candidates: [PACK],
      })
      await finish(await claim(), [''])
      expect(await lacked()).toEqual([['a', 1, 'good', []]])
    })
  })

  describe('finishing with quality copies', () => {
    // Claims an upgrade and uploads its file and HLS video under the live lease.
    async function startUpgrade() {
      const jobId = await queueJob({ kind: 'upgrade' })
      const task = await claim()
      const objectId = await store(task)
      const hlsVideoObjectId = await store(task, copyBytes(0))
      return { jobId, task, objectId, hlsVideoObjectId }
    }

    async function playedObjectId(movieId: string): Promise<string> {
      const playback = await cinemaClient(admin.headers).getPlayback({
        target: { target: { case: 'movieId', value: movieId } },
      })
      return new URL(playback.sources[0]!.url).pathname.split('/').at(-1)!
    }

    it.each([
      ['are being made', DownloadStep.COPYING],
      ['wait for their turn', DownloadStep.WAITING_FOR_COPIES],
    ])('forgets lost leases once the copies %s', async (_, copyStep) => {
      await storedCopy({ addedAt: new Date('2026-01-01T00:00:00Z') })
      const { jobId, task } = await startUpgrade()
      await ctx.db
        .update(cinemaDownloadJobs)
        .set({ leaseExpirations: 2 })
        .where(eq(cinemaDownloadJobs.id, jobId))
      const report = (step: DownloadStep) =>
        sourcesClient(admin.headers).reportDownloadProgress({
          jobId,
          leaseToken: task.leaseToken,
          downloadedBytes: 1000n,
          step,
        })

      await report(DownloadStep.CONVERTING)
      expect((await jobRow(jobId)).leaseExpirations).toBe(2)
      await report(copyStep)
      expect((await jobRow(jobId)).leaseExpirations).toBe(0)
    })

    it('logs each pause and resume, and each copy as started once', async () => {
      await storedCopy({ addedAt: new Date('2026-01-01T00:00:00Z') })
      const { jobId, task } = await startUpgrade()
      const report = (step: DownloadStep, kind?: CopyKind) =>
        sourcesClient(admin.headers).reportDownloadProgress({
          jobId,
          leaseToken: task.leaseToken,
          downloadedBytes: 1000n,
          step,
          copy: kind === undefined ? undefined : { kind, percent: 35 },
        })

      await report(DownloadStep.WAITING_FOR_COPIES)
      await report(DownloadStep.COPYING, CopyKind.H264_1080P)
      await report(DownloadStep.WAITING_FOR_COPIES, CopyKind.H264_1080P)
      await report(DownloadStep.WAITING_FOR_COPIES, CopyKind.H264_1080P)
      await report(DownloadStep.COPYING, CopyKind.H264_1080P)
      await report(DownloadStep.COPYING, CopyKind.HEVC_1080P)

      const events = await jobEvents(jobId)
      expect(
        events
          .filter((e) => ['step_changed', 'copy_started'].includes(e.kind))
          .map(({ details }) => ({ ...details, $typeName: undefined })),
      ).toEqual([
        { step: DownloadStep.WAITING_FOR_COPIES },
        { step: DownloadStep.COPYING },
        { kind: CopyKind.H264_1080P },
        { step: DownloadStep.WAITING_FOR_COPIES },
        { step: DownloadStep.COPYING },
        { kind: CopyKind.HEVC_1080P },
      ])
    })

    it('serves the old file through the Copying step, then swaps once with every copy', async () => {
      const old = await storedCopy({
        addedAt: new Date('2026-01-01T00:00:00Z'),
      })
      const { jobId, task, objectId, hlsVideoObjectId } = await startUpgrade()
      const client = sourcesClient(admin.headers)
      const lease = { jobId, leaseToken: task.leaseToken }
      const report = (kind: CopyKind, percent: number) =>
        client.reportDownloadProgress({
          ...lease,
          downloadedBytes: 1000n,
          step: DownloadStep.COPYING,
          copy: { kind, percent, secondsLeft: 60 },
        })

      await report(CopyKind.H264_1080P, 10)
      expect(
        liveDownloadStats.jobs().find((j) => j.jobId === jobId)?.copy,
      ).toEqual({ kind: 'h264_1080p', percent: 10, secondsLeft: 60 })
      await report(CopyKind.H264_1080P, 90)
      const copy1080 = await storeCopy(task, CopyKind.H264_1080P, copyBytes(1))
      await report(CopyKind.H264_720P, 0)
      const copy720 = await storeCopy(task, CopyKind.H264_720P, copyBytes(2))
      await report(CopyKind.H264_480P, 0)
      const audioObjectId = await store(task, copyBytes(3))

      // Every copy is made and uploaded, and players still get the old file.
      expect(await playedObjectId(old.movie.id)).toBe(old.file.objectId)
      expect(await jobRow(jobId)).toMatchObject({
        status: 'downloading',
        downloaderStep: 'copying',
      })

      const finish = () =>
        client.finishDownloadJob({
          ...lease,
          objectId,
          quality: storedQuality(QualityPreset.QUALITY_PRESET_4K),
          hlsVideoObjectId,
          audioTracks: [{ ...audioTracks([''])[0]!, objectId: audioObjectId }],
          copies: [
            { kind: CopyKind.H264_1080P, objectId: copy1080 },
            { kind: CopyKind.H264_720P, objectId: copy720 },
          ],
          skippedCopies: [
            {
              kind: CopyKind.H264_480P,
              reason: CopySkipReason.FAILED,
              error: 'ffmpeg exited 1',
            },
          ],
        })
      const { mediaFileId, duplicate } = await finish()
      expect(duplicate).toBe(false)
      // A retry after a lost reply gets the same answer and swaps nothing again.
      expect((await finish()).mediaFileId).toBe(mediaFileId)

      expect(await playedObjectId(old.movie.id)).toBe(objectId)
      const variants = await ctx.db
        .select()
        .from(cinemaVideoVariants)
        .where(eq(cinemaVideoVariants.mediaFileId, mediaFileId))
      expect(variants.map((v) => v.objectId).sort()).toEqual(
        [hlsVideoObjectId, copy1080, copy720].sort(),
      )
      const [file] = await ctx.db
        .select()
        .from(cinemaMediaFiles)
        .where(eq(cinemaMediaFiles.id, mediaFileId))
      expect(file).toMatchObject({
        movieId: old.movie.id,
        pendingCopyKinds: [],
        failedCopyKinds: ['h264_480p'],
      })
      const claims = new Set(
        (await ctx.db.select().from(iamObjectClaims)).map((c) => c.objectId),
      )
      expect(claims.has(copy1080) && claims.has(copy720)).toBe(true)

      // The old file is gone and every one of its objects is released once.
      const oldRows = await ctx.db
        .select()
        .from(cinemaMediaFiles)
        .where(eq(cinemaMediaFiles.id, old.file.id))
      expect(oldRows).toHaveLength(0)
      const pending = await ctx.db.select().from(cinemaPendingReleases)
      expect(pending.map((row) => row.objectId).sort()).toEqual(
        Object.values(old.objects).sort(),
      )

      const events = await jobEvents(jobId)
      expect(
        events
          .filter((e) => e.kind === 'copy_started')
          .map((e) => (e.details as { kind: CopyKind }).kind),
      ).toEqual([CopyKind.H264_1080P, CopyKind.H264_720P, CopyKind.H264_480P])
      expect(
        events.filter(
          (e) =>
            e.kind === 'step_changed' &&
            (e.details as { step: DownloadStep }).step === DownloadStep.COPYING,
        ),
      ).toHaveLength(1)
      expect(events.filter((e) => e.kind === 'finished')).toHaveLength(1)
    })

    it('swaps once to a file with no MP4 and its copies, and plays its HLS video', async () => {
      const old = await storedCopy({ addedAt: new Date() })
      const jobId = await queueJob({ kind: 'upgrade' })
      const task = await claim()
      const hlsVideoObjectId = await store(task, copyBytes(0))
      const audioObjectId = await store(task, copyBytes(3))
      const copy1080 = await storeCopy(task, CopyKind.H264_1080P, copyBytes(1))
      const copy720 = await storeCopy(task, CopyKind.H264_720P, copyBytes(2))
      expect(await playedObjectId(old.movie.id)).toBe(old.file.objectId)

      const { mediaFileId, duplicate } = await sourcesClient(
        admin.headers,
      ).finishDownloadJob({
        jobId,
        leaseToken: task.leaseToken,
        filename: 'new.mp4',
        quality: storedQuality(QualityPreset.QUALITY_PRESET_4K),
        hlsVideoObjectId,
        audioTracks: [
          {
            streamIndex: 1,
            codec: 'aac',
            channels: 2,
            isDefault: true,
            objectId: audioObjectId,
          },
        ],
        copies: [
          { kind: CopyKind.H264_1080P, objectId: copy1080 },
          { kind: CopyKind.H264_720P, objectId: copy720 },
        ],
      })
      expect(duplicate).toBe(false)

      const [file] = await ctx.db
        .select()
        .from(cinemaMediaFiles)
        .where(eq(cinemaMediaFiles.movieId, old.movie.id))
      expect(file).toMatchObject({ id: mediaFileId, objectId: null })
      const variants = await ctx.db
        .select()
        .from(cinemaVideoVariants)
        .where(eq(cinemaVideoVariants.mediaFileId, mediaFileId))
      expect(variants.map((v) => v.objectId).sort()).toEqual(
        [hlsVideoObjectId, copy1080, copy720].sort(),
      )
      // HLS plays the first variant, which must be the original and not a copy.
      const [first] = await listVideoVariantsByMediaFileId(ctx.db, mediaFileId)
      expect(first?.objectId).toBe(hlsVideoObjectId)
      const playback = await cinemaClient(admin.headers).getPlayback({
        target: { target: { case: 'movieId', value: old.movie.id } },
        capabilities: { containers: ['mp4', 'hls'] },
      })
      expect(playback.mediaFileId).toBe(mediaFileId)
      expect(playback.sources.map((source) => source.mimeType)).toEqual([
        'application/vnd.apple.mpegurl',
      ])
      const pending = await ctx.db.select().from(cinemaPendingReleases)
      expect(pending.map((row) => row.objectId).sort()).toEqual(
        Object.values(old.objects).sort(),
      )
    })

    it('removes the copies with the file when the upgrade is not a better copy', async () => {
      const old = await storedCopy({ addedAt: new Date() })
      const { jobId, task, objectId, hlsVideoObjectId } = await startUpgrade()
      const copy = await storeCopy(task, CopyKind.H264_720P, copyBytes(1))
      const res = await sourcesClient(admin.headers).finishDownloadJob({
        jobId,
        leaseToken: task.leaseToken,
        objectId,
        quality: storedQuality(),
        hlsVideoObjectId,
        copies: [{ kind: CopyKind.H264_720P, objectId: copy }],
      })
      expect(res).toMatchObject({ mediaFileId: old.file.id, duplicate: true })
      expect(await ctx.gateway.stat(copy)).toBeNull()
      expect(await playedObjectId(old.movie.id)).toBe(old.file.objectId)
    })

    it('refuses copies without the HLS video or a kind named twice, and removes the uploads', async () => {
      await storedCopy({ addedAt: new Date() })
      const { jobId, task, objectId, hlsVideoObjectId } = await startUpgrade()
      const client = sourcesClient(admin.headers)
      const lease = { jobId, leaseToken: task.leaseToken }
      const noHls = await storeCopy(task, CopyKind.H264_720P, copyBytes(1))
      expect(
        await codeOf(
          client.finishDownloadJob({
            ...lease,
            objectId,
            quality: storedQuality(QualityPreset.QUALITY_PRESET_4K),
            copies: [{ kind: CopyKind.H264_720P, objectId: noHls }],
          }),
        ),
      ).toBe(Code.InvalidArgument)
      expect(await ctx.gateway.stat(noHls)).toBeNull()

      const twice = await storeCopy(task, CopyKind.H264_720P, copyBytes(2))
      expect(
        await codeOf(
          client.finishDownloadJob({
            ...lease,
            objectId,
            quality: storedQuality(QualityPreset.QUALITY_PRESET_4K),
            hlsVideoObjectId,
            copies: [{ kind: CopyKind.H264_720P, objectId: twice }],
            skippedCopies: [
              { kind: CopyKind.H264_720P, reason: CopySkipReason.NO_SPACE },
            ],
          }),
        ),
      ).toBe(Code.InvalidArgument)
      expect(await ctx.gateway.stat(twice)).toBeNull()

      // A copy that reuses the HLS video's object is refused too.
      expect(
        await codeOf(
          client.finishDownloadJob({
            ...lease,
            objectId,
            quality: storedQuality(QualityPreset.QUALITY_PRESET_4K),
            hlsVideoObjectId,
            copies: [{ kind: CopyKind.H264_720P, objectId: hlsVideoObjectId }],
          }),
        ),
      ).toBe(Code.InvalidArgument)
      expect((await jobRow(jobId)).status).toBe('downloading')
    })

    it('stops holding a failed candidate copy room once the job moves on', async () => {
      const { jobId, task } = await startUpgrade()
      await storeCopy(task, CopyKind.H264_720P, copyBytes(1))
      expect((await jobRow(jobId)).copyTicketBytes).toBeGreaterThan(0n)
      const res = await sourcesClient(admin.headers).failDownloadJob({
        jobId,
        leaseToken: task.leaseToken,
        error: 'probed below its target',
      })
      expect(res.next).toBeDefined()
      expect((await jobRow(jobId)).copyTicketBytes).toBe(0n)
    })

    it('makes a copy sent with the finish fit whole, then holds its room until finish', async () => {
      const { jobId, task, objectId, hlsVideoObjectId } = await startUpgrade()
      const prepare = (sizeBytes: bigint, copyKind?: CopyKind) =>
        sourcesClient(admin.headers).prepareDownloadUpload({
          jobId,
          leaseToken: task.leaseToken,
          sizeBytes,
          manifestHash: TEST_MANIFEST_HASH,
          copyKind,
        })
      const inFlight = async () =>
        (await getCinemaLibraryStorage(ctx)).downloadsInFlightBytes
      const before = await inFlight()
      await createInstanceSettingsIfMissing(ctx.db)
      const used = await getPoolUsedBytes(ctx, ctx.db)
      await ctx.db.update(iamInstanceSettings).set({ storageLimitBytes: used })
      try {
        // The job's own estimate still holds room for its file, but none for a copy.
        expect(await codeOf(prepare(1n))).toBe('ok')
        expect(await codeOf(prepare(1n, CopyKind.H264_720P))).toBe(
          Code.ResourceExhausted,
        )
        await ctx.db
          .update(iamInstanceSettings)
          .set({ storageLimitBytes: used + 10n })
        expect(await codeOf(prepare(10n, CopyKind.H264_720P))).toBe('ok')
        expect(await inFlight()).toBe(before + 10n)
        // The granted copy holds its room, so the next one no longer fits.
        expect(await codeOf(prepare(1n, CopyKind.H264_480P))).toBe(
          Code.ResourceExhausted,
        )
      } finally {
        await ctx.db
          .update(iamInstanceSettings)
          .set({ storageLimitBytes: null })
      }

      // Once finished the job no longer counts as in flight.
      const copy = await storeCopy(task, CopyKind.H264_720P, copyBytes(1))
      await sourcesClient(admin.headers).finishDownloadJob({
        jobId,
        leaseToken: task.leaseToken,
        objectId,
        quality: storedQuality(QualityPreset.QUALITY_PRESET_4K),
        hlsVideoObjectId,
        copies: [{ kind: CopyKind.H264_720P, objectId: copy }],
      })
      expect(await inFlight()).toBeLessThan(before)
      // A new claim starts the job's copy tickets over.
      await ctx.db
        .update(cinemaDownloadJobs)
        .set({ status: 'queued', mediaFileId: null })
        .where(eq(cinemaDownloadJobs.id, jobId))
      await claim()
      expect((await jobRow(jobId)).copyTicketBytes).toBe(0n)
    })
  })
})

describe('FailDownloadJob', () => {
  it('hands back the next candidate, then marks the job unavailable after the third', async () => {
    const jobId = await queueJob({})
    const client = sourcesClient(admin.headers)
    const task = await claim()

    const first = await client.failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'connection reset',
    })
    expect(first.next?.location?.location.value).toBe(
      'https://cdn.example.com/1.mp4',
    )
    expect(first.next?.leaseToken).toBe(task.leaseToken)

    const second = await client.failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'timed out',
    })
    expect(second.next?.location?.location.value).toBe(
      'https://cdn.example.com/2.mp4',
    )

    const third = await client.failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'not a video',
    })
    expect(third.next).toBeUndefined()

    const job = await jobRow(jobId)
    expect(job).toMatchObject({
      status: 'unavailable',
      attempts: 3,
      error: 'not a video',
    })
    expect(
      await codeOf(
        client.failDownloadJob({
          jobId,
          leaseToken: task.leaseToken,
          error: '',
        }),
      ),
    ).toBe(Code.FailedPrecondition)
  })

  it('marks the job unavailable when it runs out of candidates early', async () => {
    const jobId = await queueJob({ candidates: [candidate(0)] })
    const task = await claim()
    const res = await sourcesClient(admin.headers).failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'gone',
    })
    expect(res.next).toBeUndefined()
    expect((await jobRow(jobId)).status).toBe('unavailable')
  })
})

describe('WaitForStorage', () => {
  const HOUR = 60 * 60 * 1000

  it('keeps the lease and attempts, and sets when to try again', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const before = Date.now()
    const res = await sourcesClient(admin.headers).waitForStorage({
      jobId,
      leaseToken: task.leaseToken,
      error: 'gateway is out of space',
    })
    expect(res.gaveUp).toBe(false)
    const retryAt = timestampDate(res.retryAt!).getTime()
    expect(retryAt - before).toBeGreaterThanOrEqual(STORAGE_WAIT_RETRY_MS)
    expect(retryAt - before).toBeLessThan(STORAGE_WAIT_RETRY_MS + 60_000)

    const job = await jobRow(jobId)
    expect(job).toMatchObject({
      status: 'downloading',
      attempts: 0,
      leaseToken: task.leaseToken,
      waitReason: 'low_storage',
    })
    expect(job.notBefore?.getTime()).toBe(retryAt)
    const waitingSince = job.waitingSince!

    // A second refusal keeps the clock that started with the first.
    await sourcesClient(admin.headers).waitForStorage({
      jobId,
      leaseToken: task.leaseToken,
      error: 'cinema library is full',
    })
    expect((await jobRow(jobId)).waitingSince).toEqual(waitingSince)
    const waits = (await jobEvents(jobId)).filter(
      (e) => e.kind === 'storage_wait',
    )
    expect(waits.map((e) => (e.details as { error: string }).error)).toEqual([
      'gateway is out of space',
      'cinema library is full',
    ])
  })

  it('keeps a downloading re-download waiting past 24 hours', async () => {
    const jobId = await queueJob({ kind: 'redownload' })
    const task = await claim()
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({
        waitReason: 'low_storage',
        waitingSince: new Date(Date.now() - STORAGE_WAIT_LIMIT_MS - HOUR),
      })
      .where(eq(cinemaDownloadJobs.id, jobId))

    const res = await sourcesClient(admin.headers).waitForStorage({
      jobId,
      leaseToken: task.leaseToken,
      error: 'gateway is out of space',
    })
    expect(res.gaveUp).toBe(false)
    expect((await jobRow(jobId)).status).toBe('downloading')
  })

  it('ends the job unavailable once it has waited 24 hours', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({
        waitReason: 'low_storage',
        waitingSince: new Date(Date.now() - STORAGE_WAIT_LIMIT_MS - HOUR),
      })
      .where(eq(cinemaDownloadJobs.id, jobId))

    const client = sourcesClient(admin.headers)
    const res = await client.waitForStorage({
      jobId,
      leaseToken: task.leaseToken,
      error: 'gateway is out of space',
    })
    expect(res.gaveUp).toBe(true)
    expect(res.retryAt).toBeUndefined()
    const job = await jobRow(jobId)
    expect(job).toMatchObject({ status: 'unavailable', attempts: 0 })
    expect(job.error).toContain('gateway is out of space')
    expect((await eventKinds(jobId)).at(-1)).toBe('unavailable')
    expect(
      await codeOf(
        client.waitForStorage({
          jobId,
          leaseToken: task.leaseToken,
          error: '',
        }),
      ),
    ).toBe(Code.FailedPrecondition)
  })

  it('gives up a copy after 24 hours and lets the job go on, but never for a re-download', async () => {
    const waitedLong = async (kind: 'upgrade' | 'redownload') => {
      await ctx.db.delete(cinemaDownloadJobs)
      const jobId = await queueJob({ kind })
      const task = await claim()
      await ctx.db
        .update(cinemaDownloadJobs)
        .set({
          waitReason: 'low_storage',
          waitingSince: new Date(Date.now() - STORAGE_WAIT_LIMIT_MS - HOUR),
          notBefore: new Date(Date.now() + HOUR),
        })
        .where(eq(cinemaDownloadJobs.id, jobId))
      const res = await sourcesClient(admin.headers).waitForStorage({
        jobId,
        leaseToken: task.leaseToken,
        error: 'cinema library is full',
        copyKind: CopyKind.H264_720P,
      })
      return { jobId, res }
    }

    const upgrade = await waitedLong('upgrade')
    expect(upgrade.res.gaveUp).toBe(true)
    // The job keeps working on its other copies and no longer holds back upgrades.
    expect(await jobRow(upgrade.jobId)).toMatchObject({
      status: 'downloading',
      waitReason: 'low_storage',
      notBefore: null,
    })
    const events = await jobEvents(upgrade.jobId)
    expect(events.map((e) => e.kind)).not.toContain('unavailable')
    expect(events.at(-1)).toMatchObject({
      kind: 'storage_wait',
      details: { error: expect.stringContaining('gave up the h264_720p copy') },
    })
    expect(events.at(-1)?.details).not.toHaveProperty(
      'retryAt',
      expect.anything(),
    )

    const redownload = await waitedLong('redownload')
    expect(redownload.res.gaveUp).toBe(false)
    expect((await jobRow(redownload.jobId)).status).toBe('downloading')
  })

  it('ends the wait when the lease expires and the job is queued again', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    await sourcesClient(admin.headers).waitForStorage({
      jobId,
      leaseToken: task.leaseToken,
      error: 'gateway is out of space',
    })
    await requeueExpiredDownloadJobs(ctx.db, new Date(Date.now() + HOUR))
    expect(await jobRow(jobId)).toMatchObject({
      status: 'queued',
      waitReason: null,
      waitingSince: null,
      notBefore: null,
    })
  })
})

describe('Play now races', () => {
  it('claims a Play now job ahead of an older high-priority job, racing its candidates', async () => {
    await queueJob({ priority: 'high' })
    const asapId = await queueJob({
      tmdbMovieId: OTHER_MOVIE_TMDB_ID,
      priority: 'low',
      mode: 'asap',
      originalLanguage: 'ja',
    })

    const task = await claim()

    expect(task.jobId).toBe(asapId)
    expect(task.mode).toBe(RequestMode.ASAP)
    expect(task.audioLanguage).toBe('ja')
    expect(task.location).toBeUndefined()
    expect(task.sizeBytes).toBeUndefined()
    expect(
      task.race.map((r) => [r.candidateIndex, r.location?.location.value]),
    ).toEqual([
      [0, 'https://cdn.example.com/0.mp4'],
      [1, 'https://cdn.example.com/1.mp4'],
      [2, 'https://cdn.example.com/2.mp4'],
    ])
  })

  it('records the winner first, then moves on to the others in rank order', async () => {
    const jobId = await queueJob({ mode: 'asap' })
    const client = sourcesClient(admin.headers)
    const task = await claim()
    const lease = { jobId, leaseToken: task.leaseToken }

    const won = await client.reportRaceWinner({ ...lease, candidateIndex: 1 })
    expect(won.leaseExpiresAt).toBeDefined()
    // A retry after a lost reply is fine; another winner is not.
    await client.reportRaceWinner({ ...lease, candidateIndex: 1 })
    expect(
      await codeOf(client.reportRaceWinner({ ...lease, candidateIndex: 2 })),
    ).toBe(Code.FailedPrecondition)
    expect(await jobRow(jobId)).toMatchObject({
      raceWinner: 1,
      candidates: [candidate(1), candidate(0), candidate(2)],
    })

    const failed = await client.failDownloadJob({ ...lease, error: 'stuck' })
    expect(failed.next?.race).toEqual([])
    expect(failed.next?.location?.location.value).toBe(
      'https://cdn.example.com/0.mp4',
    )
  })

  it('hands a requeued job that already has a winner its winner alone', async () => {
    const jobId = await queueJob({ mode: 'asap' })
    const task = await claim()
    await sourcesClient(admin.headers).reportRaceWinner({
      jobId,
      leaseToken: task.leaseToken,
      candidateIndex: 2,
    })
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'queued', leaseToken: null })
      .where(eq(cinemaDownloadJobs.id, jobId))

    const again = await claim()
    expect(again.race).toEqual([])
    expect(again.mode).toBe(RequestMode.ASAP)
    expect(again.location?.location.value).toBe('https://cdn.example.com/2.mp4')
  })

  it('falls back to one candidate at a time when the race fails before any winner', async () => {
    const jobId = await queueJob({ mode: 'asap' })
    const client = sourcesClient(admin.headers)
    const task = await claim()
    const res = await client.failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'no candidate moved any bytes',
    })
    expect(res.next?.race).toEqual([])
    expect(res.next?.location?.location.value).toBe(
      'https://cdn.example.com/0.mp4',
    )
    expect(await jobRow(jobId)).toMatchObject({
      status: 'downloading',
      attempts: 0,
      raceWinner: 0,
    })

    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'queued', leaseToken: null })
      .where(eq(cinemaDownloadJobs.id, jobId))
    const again = await claim()
    expect(again.race).toEqual([])
    expect(again.location?.location.value).toBe('https://cdn.example.com/0.mp4')

    let lease = { jobId, leaseToken: again.leaseToken }
    for (const index of [1, 2]) {
      const next = await client.failDownloadJob({ ...lease, error: 'stuck' })
      expect(next.next?.location?.location.value).toBe(
        `https://cdn.example.com/${index}.mp4`,
      )
      lease = { jobId, leaseToken: next.next!.leaseToken }
    }
    const last = await client.failDownloadJob({ ...lease, error: 'stuck' })
    expect(last.next).toBeUndefined()
    expect((await jobRow(jobId)).status).toBe('unavailable')
  })

  it('refuses a winner outside the race, or for a Download job', async () => {
    const client = sourcesClient(admin.headers)
    const asapId = await queueJob({
      mode: 'asap',
      candidates: [candidate(0), candidate(1)],
    })
    const asap = await claim()
    expect(
      await codeOf(
        client.reportRaceWinner({
          jobId: asapId,
          leaseToken: asap.leaseToken,
          candidateIndex: 2,
        }),
      ),
    ).toBe(Code.InvalidArgument)

    const whenReadyId = await queueJob({ tmdbMovieId: OTHER_MOVIE_TMDB_ID })
    const whenReady = await claim()
    expect(
      await codeOf(
        client.reportRaceWinner({
          jobId: whenReadyId,
          leaseToken: whenReady.leaseToken,
          candidateIndex: 0,
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(
      await codeOf(
        client.reportRaceWinner({
          jobId: whenReadyId,
          leaseToken: '00000000-0000-4000-8000-000000000000',
          candidateIndex: 0,
        }),
      ),
    ).toBe(Code.FailedPrecondition)
  })
})

describe('cancelling a job', () => {
  it('tells the downloader, refuses its later calls, and removes its upload', async () => {
    const jobId = await queueJob({})
    const client = sourcesClient(admin.headers)
    const task = await claim()
    const objectId = await store(task)

    const cancelled = await client.cancelDownloadJob({ jobId })
    expect(cancelled.job?.status).toBe(DownloadJobStatus.CANCELLED)
    // Cancelling again succeeds.
    await client.cancelDownloadJob({ jobId })

    const progress = await client.reportDownloadProgress({
      jobId,
      leaseToken: task.leaseToken,
      downloadedBytes: 1n,
    })
    expect(progress.cancelled).toBe(true)
    expect(
      await codeOf(
        client.prepareDownloadUpload({
          jobId,
          leaseToken: task.leaseToken,
          sizeBytes: 10n,
          manifestHash: TEST_MANIFEST_HASH,
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(
      await codeOf(
        client.finishDownloadJob({
          jobId,
          leaseToken: task.leaseToken,
          objectId,
          quality: storedQuality(),
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(await ctx.gateway.stat(objectId)).toBeNull()
  })

  it('refuses to cancel a finished job and reports a missing one', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    await sourcesClient(admin.headers).failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'x',
    })
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'unavailable' })
      .where(eq(cinemaDownloadJobs.id, jobId))
    const client = sourcesClient(admin.headers)
    expect(await codeOf(client.cancelDownloadJob({ jobId }))).toBe(
      Code.FailedPrecondition,
    )
    expect(
      await codeOf(
        client.cancelDownloadJob({
          jobId: '00000000-0000-4000-8000-000000000000',
        }),
      ),
    ).toBe(Code.NotFound)
  })
})

describe('ListDownloadJobs', () => {
  it('lists jobs newest first across pages', async () => {
    const ids: string[] = []
    for (const tmdbMovieId of [701, 702, 703]) {
      ids.push(await queueJob({ tmdbMovieId }))
    }
    const client = sourcesClient(admin.headers)
    const first = await client.listDownloadJobs({ pageSize: 2 })
    expect(first.jobs.map((j) => j.id)).toEqual([ids[2], ids[1]])
    expect(first.jobs[0]?.candidates.map((c) => c.streamTitle)).toEqual([
      'Stream 0',
      'Stream 1',
      'Stream 2',
    ])
    const second = await client.listDownloadJobs({
      pageSize: 2,
      pageToken: first.nextPageToken,
    })
    expect(second.jobs.map((j) => j.id)).toEqual([ids[0]])
    expect(second.nextPageToken).toBe('')
  })
})

describe('NAS monitor contact', () => {
  it('counts claims and progress from the downloader, not from viewers', async () => {
    const record = vi.spyOn(downloaderContact, 'record')
    try {
      const jobId = await queueJob({})
      const lease = {
        jobId,
        leaseToken: '00000000-0000-4000-8000-000000000000',
      }
      await codeOf(sourcesClient(viewer.headers).claimDownloadJob({}))
      expect(record).not.toHaveBeenCalled()

      const task = await claim()
      expect(record).toHaveBeenCalledTimes(1)
      await sourcesClient(admin.headers).reportDownloadProgress({
        ...lease,
        leaseToken: task.leaseToken,
        downloadedBytes: 1n,
      })
      expect(record).toHaveBeenCalledTimes(2)
    } finally {
      record.mockRestore()
    }
  })
})

describe('live stats', () => {
  const downloader = {
    vpnCountry: 'NL',
    vpnServer: 'nl-42',
    publicIp: '203.0.113.9',
    diskTotalBytes: 1000n,
    diskFreeBytes: 600n,
    diskUnwrittenBytes: 100n,
    diskFloorBytes: 50n,
    slotsInUse: 1,
    slotCount: 6,
    conversionsRunning: 1,
    conversionsWaiting: 2,
    oldestConversionWaitSeconds: 30,
  }
  const stats = {
    bytesPerSecond: 5_000n,
    averageBytesPerSecond: 4_000n,
    secondsLeft: 12,
    swarm: {
      piecesDone: 3,
      piecesTotal: 10,
      connectedSeeders: 2,
      activePeers: 3,
      knownPeers: 8,
      peersShared: true,
    },
  }

  it('keeps the downloader status from a claim poll', async () => {
    await sourcesClient(admin.headers).claimDownloadJob({ downloader })
    expect(liveDownloadStats.downloader()).toEqual({
      ...downloader,
      copyQueue: [],
    })
  })

  it('names the copy queue by job, without unknown jobs and bad entries', async () => {
    const jobId = await queueJob({})
    const { displayTitle } = await jobRow(jobId)
    const encoding = (percent: number) => ({
      kind: CopyKind.HEVC_1080P,
      state: {
        case: 'encoding' as const,
        value: { percent, secondsLeft: 3_900 },
      },
    })
    const entry: MessageInitShape<typeof CopyQueueEntrySchema> = {
      jobId,
      step: CopyQueueStep.ENCODING,
      files: [
        { kind: CopyKind.H264_720P, state: { case: 'made', value: {} } },
        encoding(42),
        { kind: CopyKind.HEVC_4K },
      ],
    }
    const progress = {
      phase: SavingPhase.UPLOADING,
      totalBytes: 1000n,
      bytesPerSecond: 50n,
      secondsLeft: 12,
    }
    const saving = (doneBytes: bigint) => ({
      kind: CopyKind.H264_1080P,
      state: { case: 'saving' as const, value: { ...progress, doneBytes } },
    })
    const files: typeof entry.files = [
      {
        kind: CopyKind.UNSPECIFIED,
        state: { case: 'storedInMs', value: 95_400 },
      },
      saving(400n),
    ]
    const report = (
      copyQueue: MessageInitShape<typeof CopyQueueEntrySchema>[],
    ) =>
      sourcesClient(admin.headers).claimDownloadJob({
        asapOnly: true,
        downloader: { ...downloader, copyQueue },
      })
    await report([
      entry,
      { ...entry, jobId: '00000000-0000-4000-8000-000000000000' },
      { ...entry, jobId: 'not-a-job' },
      { ...entry, files: [encoding(101)] },
      { jobId, step: CopyQueueStep.SAVING, files: [saving(1001n)] },
      { ...entry, step: CopyQueueStep.UNSPECIFIED },
      { jobId, step: CopyQueueStep.SAVING, files },
    ])
    const abort = new AbortController()
    try {
      const stream = sourcesClient(admin.headers)
        .watchDownloadStats({}, { signal: abort.signal })
        [Symbol.asyncIterator]()
      const { value } = await stream.next()
      expect(value!.downloader?.copyQueue).toMatchObject([
        { ...entry, displayTitle },
        { jobId, step: CopyQueueStep.SAVING, files },
      ])
    } finally {
      abort.abort()
    }
  })

  it('streams a progress report to an open admin stream within a second', async () => {
    await queueJob({})
    const task = await claim()
    const abort = new AbortController()
    const stream = sourcesClient(admin.headers)
      .watchDownloadStats({}, { signal: abort.signal })
      [Symbol.asyncIterator]()
    try {
      await stream.next()
      const started = Date.now()
      const res = await sourcesClient(admin.headers).reportDownloadProgress({
        jobId: task.jobId,
        leaseToken: task.leaseToken,
        downloadedBytes: 100n,
        totalBytes: 1000n,
        stats,
        downloader,
      })
      expect(res.cancelled).toBe(false)
      for (;;) {
        const { value } = await stream.next()
        const job = value!.jobs.find(
          (j: LiveDownloadJob) => j.jobId === task.jobId,
        )
        if (job) {
          expect(job.stats?.bytesPerSecond).toBe(5_000n)
          expect(job.stats?.swarm?.peersShared).toBe(true)
          expect(value!.downloader?.vpnServer).toBe('nl-42')
          break
        }
      }
      expect(Date.now() - started).toBeLessThan(1_500)
    } finally {
      abort.abort()
    }
  })

  it('drops bad stats and still records the report and renews the lease', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const res = await sourcesClient(admin.headers).reportDownloadProgress({
      jobId,
      leaseToken: task.leaseToken,
      downloadedBytes: 77n,
      stats: { ...stats, swarm: { ...stats.swarm, piecesDone: 11 } },
    })
    expect(res.cancelled).toBe(false)
    expect(res.leaseExpiresAt).toBeDefined()
    expect((await jobRow(jobId)).downloadedBytes).toBe(77n)
    expect(liveDownloadStats.jobs().some((j) => j.jobId === jobId)).toBe(false)
  })

  it('keeps conversion progress, and drops a bad one without losing the stats', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    await sourcesClient(admin.headers).reportDownloadProgress({
      jobId,
      leaseToken: task.leaseToken,
      downloadedBytes: 1000n,
      step: DownloadStep.CONVERTING,
      conversion: { percent: 42, secondsLeft: 600 },
    })
    expect(
      liveDownloadStats.jobs().find((j) => j.jobId === jobId),
    ).toMatchObject({
      stats: null,
      conversion: { percent: 42, secondsLeft: 600 },
    })

    await sourcesClient(admin.headers).reportDownloadProgress({
      jobId,
      leaseToken: task.leaseToken,
      downloadedBytes: 1000n,
      stats,
      conversion: { percent: 101 },
    })
    expect(
      liveDownloadStats.jobs().find((j) => j.jobId === jobId),
    ).toMatchObject({ stats: { bytesPerSecond: 5_000 }, conversion: null })

    // Once a report carries neither, the job leaves the live stats at once.
    await sourcesClient(admin.headers).reportDownloadProgress({
      jobId,
      leaseToken: task.leaseToken,
      downloadedBytes: 1000n,
    })
    expect(liveDownloadStats.jobs().some((j) => j.jobId === jobId)).toBe(false)
  })

  it('keeps saving progress, and drops a bad one', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    await sourcesClient(admin.headers).reportDownloadProgress({
      jobId,
      leaseToken: task.leaseToken,
      downloadedBytes: 1000n,
      step: DownloadStep.SAVING,
      saving: {
        phase: SavingPhase.UPLOADING,
        doneBytes: 400n,
        totalBytes: 1000n,
        bytesPerSecond: 50n,
        secondsLeft: 12,
      },
    })
    expect(
      liveDownloadStats.jobs().find((j) => j.jobId === jobId),
    ).toMatchObject({
      saving: {
        phase: 'uploading',
        doneBytes: 400n,
        totalBytes: 1000n,
        bytesPerSecond: 50,
        secondsLeft: 12,
      },
    })

    // More done than the total, or no phase, is dropped.
    for (const saving of [
      { phase: SavingPhase.HASHING, doneBytes: 2000n, totalBytes: 1000n },
      { doneBytes: 1n, totalBytes: 1000n },
    ]) {
      await sourcesClient(admin.headers).reportDownloadProgress({
        jobId,
        leaseToken: task.leaseToken,
        downloadedBytes: 1000n,
        saving,
      })
      expect(liveDownloadStats.jobs().some((j) => j.jobId === jobId)).toBe(
        false,
      )
    }
  })

  it('records the new conversion steps as events', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    for (const step of [
      DownloadStep.WAITING_FOR_CONVERSION,
      DownloadStep.CONVERTING,
      DownloadStep.CONVERTING_AUDIO,
      DownloadStep.EXTRACTING_SUBTITLES,
    ]) {
      await sourcesClient(admin.headers).reportDownloadProgress({
        jobId,
        leaseToken: task.leaseToken,
        downloadedBytes: 1000n,
        step,
      })
    }
    expect((await jobRow(jobId)).downloaderStep).toBe('extracting_subtitles')
    const { events } = await sourcesClient(admin.headers).getDownloadJobEvents({
      jobId,
    })
    const steps = events.flatMap((e) =>
      e.details.case === 'stepChanged' ? [e.details.value.step] : [],
    )
    expect(steps).toEqual([
      DownloadStep.WAITING_FOR_CONVERSION,
      DownloadStep.CONVERTING,
      DownloadStep.CONVERTING_AUDIO,
      DownloadStep.EXTRACTING_SUBTITLES,
    ])
  })

  it('keeps no stats for a report on a lost lease', async () => {
    const jobId = await queueJob({})
    await claim()
    const res = await sourcesClient(admin.headers).reportDownloadProgress({
      jobId,
      leaseToken: '00000000-0000-4000-8000-000000000000',
      downloadedBytes: 1n,
      stats,
    })
    expect(res.cancelled).toBe(true)
    expect(liveDownloadStats.jobs().some((j) => j.jobId === jobId)).toBe(false)
  })
})

describe('PlanCopies', () => {
  const hdrRemux = {
    width: 3840,
    height: 2160,
    codec: VideoCodec.HEVC,
    range: VideoRange.PQ,
    bitrate: 60_000_000n,
  }

  it('plans tone-mapped H.264 and HDR copies of a 4K HDR remux under the lease', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const { copies } = await sourcesClient(admin.headers).planCopies({
      jobId,
      leaseToken: task.leaseToken,
      video: hdrRemux,
    })
    expect(copies.map((copy) => [copy.kind, copy.width, copy.height])).toEqual([
      [CopyKind.H264_1080P, 1920, 1080],
      [CopyKind.H264_720P, 1280, 720],
      [CopyKind.H264_480P, 854, 480],
      [CopyKind.HEVC_1080P, 1920, 1080],
      [CopyKind.HEVC_720P, 1280, 720],
      [CopyKind.HEVC_4K, 3840, 2160],
    ])
    expect(copies[0]).toMatchObject({
      codec: VideoCodec.H264,
      averageBitrate: 6_000_000n,
      maxBitrate: 9_000_000n,
      bufferBits: 18_000_000n,
      toneMap: ToneMap.PQ_TO_SDR,
    })
  })

  it('plans no copies for Dolby Vision 5', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const { copies } = await sourcesClient(admin.headers).planCopies({
      jobId,
      leaseToken: task.leaseToken,
      video: { ...hdrRemux, dolbyVisionProfile: 5 },
    })
    expect(copies).toEqual([])
  })

  it('refuses a stale lease and a video with no codec', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const client = sourcesClient(admin.headers)
    expect(
      await codeOf(
        client.planCopies({
          jobId,
          leaseToken: '00000000-0000-4000-8000-000000000000',
          video: hdrRemux,
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(
      await codeOf(
        client.planCopies({
          jobId,
          leaseToken: task.leaseToken,
          video: { ...hdrRemux, codec: VideoCodec.UNSPECIFIED },
        }),
      ),
    ).toBe(Code.InvalidArgument)
  })
})

describe('copies of a finished new title', () => {
  // The 720p and 480p copies of the 136-minute test movie at their average rates.
  const ESTIMATE_720P = (8_160_000n * 3_000_000n) / 8000n
  const ESTIMATE_480P = (8_160_000n * 1_500_000n) / 8000n

  // Finishes a claimed job with an HLS video and the 720p and 480p copies planned.
  async function finishWithCopies() {
    const task = await claim()
    const objectId = await store(task)
    const hlsVideoObjectId = await store(task, copyBytes(0))
    const res = await sourcesClient(admin.headers).finishDownloadJob({
      jobId: task.jobId,
      leaseToken: task.leaseToken,
      objectId,
      quality: storedQuality(),
      hlsVideoObjectId,
      plannedCopies: [CopyKind.H264_720P, CopyKind.H264_480P],
    })
    return { task, hlsVideoObjectId, ...res }
  }

  async function mediaFile(id: string) {
    const [row] = await ctx.db
      .select()
      .from(cinemaMediaFiles)
      .where(eq(cinemaMediaFiles.id, id))
    return row
  }

  async function copiesInFlight(): Promise<bigint> {
    return (await getCinemaLibraryStorage(ctx)).downloadsInFlightBytes
  }

  it('plays after finish and gains a 720p variant through AddCopy', async () => {
    await queueJob({})
    const before = await copiesInFlight()
    const { task, hlsVideoObjectId, mediaFileId, duplicate } =
      await finishWithCopies()
    expect(duplicate).toBe(false)
    const playable = await getPlayableMovieIdsByTmdbIds(ctx.db, [MOVIE_TMDB_ID])
    expect(playable.has(MOVIE_TMDB_ID)).toBe(true)
    expect((await mediaFile(mediaFileId))?.pendingCopyKinds).toEqual([
      'h264_720p',
      'h264_480p',
    ])
    // Both copies hold room until they are stored.
    expect(await copiesInFlight()).toBe(before + ESTIMATE_720P + ESTIMATE_480P)

    const client = sourcesClient(admin.headers)
    const copy = await storeCopy(task, CopyKind.H264_720P, copyBytes(1))
    const secondCopy = await storeCopy(task, CopyKind.H264_720P, copyBytes(2))
    const add = () =>
      client.addCopy({
        jobId: task.jobId,
        leaseToken: task.leaseToken,
        kind: CopyKind.H264_720P,
        objectId: copy,
      })
    await add()
    // A retry after a lost reply passes and adds nothing.
    await add()

    const variants = await ctx.db
      .select()
      .from(cinemaVideoVariants)
      .where(eq(cinemaVideoVariants.mediaFileId, mediaFileId))
    expect(variants.map((v) => v.objectId).sort()).toEqual(
      [hlsVideoObjectId, copy].sort(),
    )
    const [claimRow] = await ctx.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, copy))
    expect(claimRow).toMatchObject({ app: 'cinema', householdId: null })
    expect((await mediaFile(mediaFileId))?.pendingCopyKinds).toEqual([
      'h264_480p',
    ])
    expect(await copiesInFlight()).toBe(before + ESTIMATE_480P)

    // A second 720p copy, as a re-encode after a lost reply would make, is refused and deleted,
    // and no more 720p tickets are handed out.
    expect(
      await codeOf(
        client.addCopy({
          jobId: task.jobId,
          leaseToken: task.leaseToken,
          kind: CopyKind.H264_720P,
          objectId: secondCopy,
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(await ctx.gateway.stat(secondCopy)).toBeNull()
    expect(
      await codeOf(storeCopy(task, CopyKind.H264_720P, copyBytes(4))),
    ).toBe(Code.FailedPrecondition)

    // The 480p copy failed for good: it is no longer pending and not wanted again.
    await client.skipCopy({
      jobId: task.jobId,
      leaseToken: task.leaseToken,
      kind: CopyKind.H264_480P,
      reason: CopySkipReason.FAILED,
      error: 'ffmpeg exited 1',
    })
    expect(await mediaFile(mediaFileId)).toMatchObject({
      pendingCopyKinds: [],
      failedCopyKinds: ['h264_480p'],
    })
    expect(await copiesInFlight()).toBe(before)
    expect(
      await codeOf(storeCopy(task, CopyKind.H264_480P, copyBytes(3))),
    ).toBe(Code.FailedPrecondition)
  })

  it('says a duplicate finish was not stored, and takes no copies for it', async () => {
    const [movie] = await ctx.db
      .insert(cinemaMovies)
      .values({ tmdbId: MOVIE_TMDB_ID, title: 'The Matrix', overview: '' })
      .returning()
    const existingObject = `obj-existing-${Date.now()}`
    await ctx.db
      .insert(iamObjectClaims)
      .values({ objectId: existingObject, app: 'cinema', bytes: 10n })
    const [existing] = await ctx.db
      .insert(cinemaMediaFiles)
      .values({
        objectId: existingObject,
        filename: 'old.mp4',
        container: 'mp4',
        movieId: movie!.id,
      })
      .returning()

    await queueJob({})
    const { task, mediaFileId, duplicate } = await finishWithCopies()
    expect(mediaFileId).toBe(existing!.id)
    expect(duplicate).toBe(true)
    expect((await mediaFile(existing!.id))?.pendingCopyKinds).toEqual([])
    expect(
      await codeOf(storeCopy(task, CopyKind.H264_720P, copyBytes(1))),
    ).toBe(Code.FailedPrecondition)

    // A retry after a lost reply says so too.
    const again = await sourcesClient(admin.headers).finishDownloadJob({
      jobId: task.jobId,
      leaseToken: task.leaseToken,
      objectId: 'obj-unused',
    })
    expect(again).toMatchObject({ mediaFileId: existing!.id, duplicate: true })
  })

  it('refuses AddCopy on a removed file and deletes the upload', async () => {
    await queueJob({})
    const before = await copiesInFlight()
    const { task, mediaFileId } = await finishWithCopies()
    const copy = await storeCopy(task, CopyKind.H264_720P, copyBytes(1))
    expect(await removeMediaFile(ctx, mediaFileId)).toBe(true)
    // A removed file's copies stop holding room.
    expect(await copiesInFlight()).toBe(before)

    const client = sourcesClient(admin.headers)
    expect(
      await codeOf(
        client.addCopy({
          jobId: task.jobId,
          leaseToken: task.leaseToken,
          kind: CopyKind.H264_720P,
          objectId: copy,
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(await ctx.gateway.stat(copy)).toBeNull()
    // Skipping a copy of a removed file does nothing.
    expect(
      await codeOf(
        client.skipCopy({
          jobId: task.jobId,
          leaseToken: task.leaseToken,
          kind: CopyKind.H264_480P,
          reason: CopySkipReason.FAILED,
        }),
      ),
    ).toBe('ok')
  })

  it('stops counting pending copies once their deadline passes', async () => {
    await queueJob({})
    const before = await copiesInFlight()
    const { mediaFileId } = await finishWithCopies()
    expect(await copiesInFlight()).toBe(before + ESTIMATE_720P + ESTIMATE_480P)
    await ctx.db
      .update(cinemaMediaFiles)
      .set({ pendingCopiesUntil: new Date(Date.now() - 1000) })
      .where(eq(cinemaMediaFiles.id, mediaFileId))
    expect(await copiesInFlight()).toBe(before)
  })

  it('takes no copies for a file with no HLS video, so a copy never plays as the original', async () => {
    await queueJob({})
    const before = await copiesInFlight()
    const task = await claim()
    const objectId = await store(task)
    const client = sourcesClient(admin.headers)
    const { mediaFileId } = await client.finishDownloadJob({
      jobId: task.jobId,
      leaseToken: task.leaseToken,
      objectId,
      quality: storedQuality(),
      plannedCopies: [CopyKind.H264_720P],
    })
    expect((await mediaFile(mediaFileId))?.pendingCopyKinds).toEqual([])
    expect(await copiesInFlight()).toBe(before)
    expect(
      await codeOf(storeCopy(task, CopyKind.H264_720P, copyBytes(1))),
    ).toBe(Code.FailedPrecondition)
    const variants = await ctx.db
      .select()
      .from(cinemaVideoVariants)
      .where(eq(cinemaVideoVariants.mediaFileId, mediaFileId))
    expect(variants).toEqual([])
  })

  it('refuses AddCopy and SkipCopy before the job finished', async () => {
    await queueJob({})
    const task = await claim()
    // Before finish a copy ticket is for a copy sent with the finish.
    const copy = await storeCopy(task, CopyKind.H264_720P, copyBytes(1))
    const client = sourcesClient(admin.headers)
    const lease = { jobId: task.jobId, leaseToken: task.leaseToken }
    expect(
      await codeOf(
        client.addCopy({ ...lease, kind: CopyKind.H264_720P, objectId: copy }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(
      await codeOf(
        client.skipCopy({
          ...lease,
          kind: CopyKind.H264_720P,
          reason: CopySkipReason.FAILED,
        }),
      ),
    ).toBe(Code.FailedPrecondition)
  })

  it('refuses a copy ticket beyond its estimate when full, and skips that copy for space', async () => {
    await queueJob({})
    const { task, mediaFileId } = await finishWithCopies()
    const client = sourcesClient(admin.headers)
    const prepare = (kind: CopyKind, sizeBytes: bigint) =>
      client.prepareDownloadUpload({
        jobId: task.jobId,
        leaseToken: task.leaseToken,
        sizeBytes,
        manifestHash: TEST_MANIFEST_HASH,
        copyKind: kind,
      })

    // The pending estimate already counts, so only bytes beyond it need room.
    await createInstanceSettingsIfMissing(ctx.db)
    await ctx.db
      .update(iamInstanceSettings)
      .set({ storageLimitBytes: await getPoolUsedBytes(ctx, ctx.db) })
    try {
      expect(await codeOf(prepare(CopyKind.H264_720P, ESTIMATE_720P))).toBe(
        'ok',
      )
      expect(
        await codeOf(prepare(CopyKind.H264_720P, ESTIMATE_720P + 1n)),
      ).toBe(Code.ResourceExhausted)
      // A kind that was never planned gets no ticket.
      expect(await codeOf(prepare(CopyKind.H264_1080P, 1n))).toBe(
        Code.FailedPrecondition,
      )
    } finally {
      await ctx.db.update(iamInstanceSettings).set({ storageLimitBytes: null })
    }

    await client.skipCopy({
      jobId: task.jobId,
      leaseToken: task.leaseToken,
      kind: CopyKind.H264_720P,
      reason: CopySkipReason.NO_SPACE,
      error: 'Cinema library storage is full',
    })
    expect(await mediaFile(mediaFileId)).toMatchObject({
      pendingCopyKinds: ['h264_480p'],
      failedCopyKinds: [],
    })
  })

  it('refuses an unset copy kind or skip reason', async () => {
    await queueJob({})
    const { task } = await finishWithCopies()
    const client = sourcesClient(admin.headers)
    const lease = { jobId: task.jobId, leaseToken: task.leaseToken }
    expect(
      await codeOf(
        client.skipCopy({ ...lease, reason: CopySkipReason.FAILED }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(client.skipCopy({ ...lease, kind: CopyKind.H264_720P })),
    ).toBe(Code.InvalidArgument)
  })
})

describe('access', () => {
  it('gives a viewer PermissionDenied on every downloader and job RPC', async () => {
    const jobId = await queueJob({})
    const lease = { jobId, leaseToken: '00000000-0000-4000-8000-000000000000' }
    const client = sourcesClient(viewer.headers)
    const calls: (() => Promise<unknown>)[] = [
      () => client.claimDownloadJob({}),
      () => client.reportDownloadProgress({ ...lease, downloadedBytes: 0n }),
      () =>
        client.prepareDownloadUpload({
          ...lease,
          sizeBytes: 10n,
          manifestHash: TEST_MANIFEST_HASH,
        }),
      () => client.finishDownloadJob({ ...lease, objectId: 'obj' }),
      () => client.failDownloadJob({ ...lease, error: 'x' }),
      () => client.reportRaceWinner({ ...lease, candidateIndex: 0 }),
      () => client.planCopies({ ...lease }),
      () => client.addCopy({ ...lease, objectId: 'obj' }),
      () => client.skipCopy({ ...lease }),
      () => client.listDownloadJobs({}),
      () => client.cancelDownloadJob({ jobId }),
    ]
    for (const call of calls) {
      expect(await codeOf(call())).toBe(Code.PermissionDenied)
    }
    expect((await jobRow(jobId)).status).toBe('queued')
  })
})

describe('the job event log', () => {
  it('records a requested movie from request to ready, in order', async () => {
    const requester = await makeCinemaViewer(`log-${Date.now()}@example.com`)
    await sourcesClient(requester.headers).requestTitle({
      target: { target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } },
    })
    const [job] = await ctx.db
      .select()
      .from(cinemaDownloadJobs)
      .where(eq(cinemaDownloadJobs.tmdbMovieId, MOVIE_TMDB_ID))
    const jobId = job!.id
    // Stands in for the candidate worker.
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ candidates: [candidate(0), candidate(1)] })
      .where(eq(cinemaDownloadJobs.id, jobId))

    const client = sourcesClient(admin.headers)
    const task = await claim()
    const lease = { jobId, leaseToken: task.leaseToken }
    await client.reportDownloadProgress({
      ...lease,
      downloadedBytes: 0n,
      step: DownloadStep.CONNECTING,
    })
    expect((await jobRow(jobId)).downloaderStep).toBe('connecting')
    await client.reportDownloadProgress({
      ...lease,
      downloadedBytes: 100n,
      totalBytes: 1000n,
      step: DownloadStep.DOWNLOADING,
      fileChoice: fileChoice(0),
    })
    // The same step again logs nothing.
    await client.reportDownloadProgress({
      ...lease,
      downloadedBytes: 900n,
      step: DownloadStep.DOWNLOADING,
    })
    await client.reportDownloadProgress({
      ...lease,
      downloadedBytes: 1000n,
      step: DownloadStep.SAVING,
    })
    const objectId = await store(task)
    const { mediaFileId } = await client.finishDownloadJob({
      ...lease,
      objectId,
      quality: storedQuality(),
    })

    const events = await jobEvents(jobId)
    expect(events.map((e) => e.kind)).toEqual([
      'requested',
      'claimed',
      'attempt_started',
      'step_changed',
      'step_changed',
      'file_chosen',
      'step_changed',
      'finished',
    ])
    expect(events[0]).toMatchObject({
      userId: requester.id,
      details: {
        mode: RequestMode.WHEN_READY,
        priority: RequestPriority.HIGH,
      },
    })
    expect(events[2]!.details).toMatchObject({ candidateIndex: 0 })
    expect(events.slice(3, 7).map((e) => e.details)).toMatchObject([
      { step: DownloadStep.CONNECTING },
      { step: DownloadStep.DOWNLOADING },
      { choice: { candidateIndex: 0, chosenIndex: 1, files: [{}, {}] } },
      { step: DownloadStep.SAVING },
    ])
    expect(events[7]!.details).toMatchObject({ candidateIndex: 0, mediaFileId })
  })

  it('records a Play now race, a stall, and a failed candidate', async () => {
    const jobId = await queueJob({ mode: 'asap' })
    const client = sourcesClient(admin.headers)
    const task = await claim()
    const lease = { jobId, leaseToken: task.leaseToken }

    const racers = [0, 1, 2].map((candidateIndex) => ({
      candidateIndex,
      downloadedBytes: BigInt(candidateIndex * 100),
      bytesPerSecond: BigInt(candidateIndex * 10),
    }))
    await client.reportRaceWinner({ ...lease, candidateIndex: 2, racers })
    // A retry after a lost reply logs nothing more.
    await client.reportRaceWinner({ ...lease, candidateIndex: 2, racers })
    await client.reportDownloadProgress({
      ...lease,
      downloadedBytes: 200n,
      step: DownloadStep.DOWNLOADING,
      fileChoice: fileChoice(2),
    })
    await client.startServingDownload(lease)
    await client.startServingDownload(lease)
    for (const stalled of [true, true, false]) {
      await client.reportDownloadProgress({
        ...lease,
        downloadedBytes: 300n,
        step: DownloadStep.DOWNLOADING,
        stalled,
      })
    }
    const failed = await client.failDownloadJob({
      ...lease,
      error: 'lost its peers',
      step: DownloadStep.DOWNLOADING,
    })
    expect(failed.next?.location?.location.value).toBe(
      'https://cdn.example.com/0.mp4',
    )
    const reset = await jobRow(jobId)
    expect(reset.downloadedBytes).toBe(0n)
    expect(reset.downloaderStep).toBeNull()
    // The next candidate is not raced, so the downloader sends 0 and the job's own index is kept.
    await client.reportDownloadProgress({
      ...lease,
      downloadedBytes: 0n,
      step: DownloadStep.CONNECTING,
      fileChoice: fileChoice(0),
    })

    const events = await jobEvents(jobId)
    expect(events.map((e) => e.kind)).toEqual([
      'claimed',
      'attempt_started',
      'attempt_started',
      'attempt_started',
      'race_finished',
      'step_changed',
      'file_chosen',
      'serving_started',
      'stall_started',
      'stall_ended',
      'attempt_failed',
      'attempt_started',
      'step_changed',
      'file_chosen',
    ])
    expect(events.slice(1, 4).map((e) => e.details)).toMatchObject([
      { candidateIndex: 0 },
      { candidateIndex: 1 },
      { candidateIndex: 2 },
    ])
    expect(events[4]!.details).toMatchObject({
      winnerIndex: 2,
      racers: racers.map((r) => ({ candidateIndex: r.candidateIndex })),
    })
    expect(events[6]!.details).toMatchObject({ choice: { candidateIndex: 2 } })
    expect(events[10]!.details).toMatchObject({
      candidateIndex: 0,
      step: DownloadStep.DOWNLOADING,
      error: 'lost its peers',
    })
    expect(events[11]!.details).toMatchObject({ candidateIndex: 1 })
    expect(events[13]!.details).toMatchObject({ choice: { candidateIndex: 1 } })
  })

  it('records a lost race as a failed attempt and starts the top candidate alone', async () => {
    const jobId = await queueJob({ mode: 'asap' })
    const task = await claim()
    await sourcesClient(admin.headers).failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'no candidate moved any bytes',
      step: DownloadStep.CONNECTING,
    })
    const events = await jobEvents(jobId)
    expect(events.slice(-2)).toMatchObject([
      {
        kind: 'attempt_failed',
        details: {
          candidateIndex: 0,
          step: DownloadStep.CONNECTING,
          error: 'no candidate moved any bytes',
        },
      },
      { kind: 'attempt_started', details: { candidateIndex: 0 } },
    ])
  })

  it('records a claimed job with no candidate left as unavailable', async () => {
    const jobId = await queueJob({ candidates: [] })
    const res = await sourcesClient(admin.headers).claimDownloadJob({})
    expect(res.task).toBeUndefined()
    expect(await eventKinds(jobId)).toEqual(['claimed', 'unavailable'])
  })

  it('records a release and clears the reported step', async () => {
    const jobId = await queueJob({})
    const client = sourcesClient(admin.headers)
    const task = await claim()
    const lease = { jobId, leaseToken: task.leaseToken }
    await client.reportDownloadProgress({
      ...lease,
      downloadedBytes: 10n,
      step: DownloadStep.DOWNLOADING,
    })
    await client.releaseDownloadJob(lease)
    // A repeat finds no lease and logs nothing.
    await client.releaseDownloadJob(lease)

    expect((await jobRow(jobId)).downloaderStep).toBeNull()
    expect(await eventKinds(jobId)).toEqual([
      'claimed',
      'attempt_started',
      'step_changed',
      'released',
    ])
  })

  it('records who cancelled a job, once', async () => {
    const jobId = await queueJob({})
    const client = sourcesClient(admin.headers)
    await client.cancelDownloadJob({ jobId })
    await client.cancelDownloadJob({ jobId })
    expect(await jobEvents(jobId)).toMatchObject([
      {
        kind: 'cancelled',
        userId: admin.id,
        details: { bySuperAdmin: true },
      },
    ])
  })
})

describe('release history recording', () => {
  function torrentCandidate(
    hexChar: string,
    overrides: Partial<StoredCandidate> = {},
  ): StoredCandidate {
    return {
      sourceId: '00000000-0000-4000-8000-000000000001',
      sourceName: 'Test Source',
      streamTitle: `Torrent ${hexChar}`,
      transport: 'bittorrent',
      infoHash: hexChar.repeat(40),
      trackers: ['udp://tracker.example:80'],
      sizeBytes: 2_000_000,
      releaseType: 'web',
      releaseGroup: 'FLUX',
      bingeGroup: 'torrentio|1080p|FLUX',
      ...overrides,
    }
  }

  it('records a finished torrent with stall count, serving format, and confirmed metadata', async () => {
    const first = torrentCandidate('a')
    const second = torrentCandidate('b', { releaseGroup: 'NTb' })
    const jobId = await queueJob({
      mode: 'asap',
      candidates: [first, second],
    })
    const client = sourcesClient(admin.headers)
    const task = await claim()
    const lease = { jobId, leaseToken: task.leaseToken }

    await client.reportRaceWinner({
      ...lease,
      candidateIndex: 0,
      racers: [{ candidateIndex: 0, downloadedBytes: 100n }],
    })
    // First attempt stalls once and fails; its stall should not count against attempt 1.
    await client.reportDownloadProgress({
      ...lease,
      downloadedBytes: 100n,
      stalled: true,
      step: DownloadStep.DOWNLOADING,
    })
    await client.failDownloadJob({
      ...lease,
      error: 'lost peers',
      step: DownloadStep.DOWNLOADING,
    })

    // Second attempt serves from the relay, stalls twice, and finishes.
    await client.startServingDownload(lease)
    for (const stalled of [true, false, true, false]) {
      await client.reportDownloadProgress({
        ...lease,
        downloadedBytes: 500n,
        stalled,
        step: DownloadStep.DOWNLOADING,
      })
    }
    const objectId = await store(task)
    await client.finishDownloadJob({
      ...lease,
      objectId,
      quality: storedQuality(QualityPreset.QUALITY_PRESET_1080P),
    })

    const rows = await getReleaseHistoryForTarget(ctx.db, {
      kind: 'movie',
      tmdbMovieId: MOVIE_TMDB_ID,
    })
    const byHash = new Map(rows.map((r) => [r.infoHash, r]))
    expect(byHash.get('a'.repeat(40))).toMatchObject({
      status: 'bad',
      failureCount: 1,
      successCount: 0,
      releaseGroup: 'FLUX',
    })
    expect(byHash.get('b'.repeat(40))).toMatchObject({
      status: 'good',
      successCount: 1,
      failureCount: 0,
      stallCount: 2,
      matchedPreset: '1080p',
      videoCodec: 'h264',
      container: 'mp4',
      releaseType: 'web',
      releaseGroup: 'NTb',
      bingeGroup: 'torrentio|1080p|FLUX',
      trackers: ['udp://tracker.example:80'],
    })
  })

  it('promotes episode packScope to season when file_chosen lists multiple video files', async () => {
    const jobId = await queueJob({
      episode: [1, 1],
      candidates: [torrentCandidate('c', { packScope: 'episode' })],
    })
    const client = sourcesClient(admin.headers)
    const task = await claim()
    const lease = { jobId, leaseToken: task.leaseToken }

    await client.reportDownloadProgress({
      ...lease,
      downloadedBytes: 200n,
      step: DownloadStep.DOWNLOADING,
      fileChoice: {
        candidateIndex: 0,
        files: [
          { index: 0, path: 'Show.S01/sample.mkv', sizeBytes: 10n },
          { index: 1, path: 'Show.S01/Show.S01E01.mkv', sizeBytes: 1000n },
          { index: 2, path: 'Show.S01/Show.S01E02.mkv', sizeBytes: 1000n },
        ],
        chosenIndex: 1,
        reason: FileChoiceReason.SOURCE_INDEX,
      },
    })
    const objectId = await store(task)
    await client.finishDownloadJob({
      ...lease,
      objectId,
      quality: storedQuality(),
    })

    const rows = await getReleaseHistoryForTarget(ctx.db, {
      kind: 'series',
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: 1,
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: 1,
      infoHash: 'c'.repeat(40),
      status: 'good',
      packScope: 'season',
    })
  })

  it('downgrades mislabeled packScope to episode when file_chosen has only one non-sample video', async () => {
    const jobId = await queueJob({
      episode: [1, 1],
      candidates: [torrentCandidate('f', { packScope: 'season' })],
    })
    const client = sourcesClient(admin.headers)
    const task = await claim()
    const lease = { jobId, leaseToken: task.leaseToken }

    await client.reportDownloadProgress({
      ...lease,
      downloadedBytes: 200n,
      step: DownloadStep.DOWNLOADING,
      fileChoice: {
        candidateIndex: 0,
        files: [
          { index: 0, path: 'Show.S01E01/sample.mkv', sizeBytes: 10n },
          { index: 1, path: 'Show.S01E01/Show.S01E01.mkv', sizeBytes: 1000n },
          { index: 2, path: 'Show.S01E01/Show.S01E01.srt', sizeBytes: 5n },
        ],
        chosenIndex: 1,
        reason: FileChoiceReason.LARGEST_VIDEO,
      },
    })
    const objectId = await store(task)
    await client.finishDownloadJob({
      ...lease,
      objectId,
      quality: storedQuality(),
    })

    const rows = await getReleaseHistoryForTarget(ctx.db, {
      kind: 'series',
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: 1,
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: 1,
      infoHash: 'f'.repeat(40),
      status: 'good',
      packScope: 'episode',
    })
  })

  it('stores multi-season series packs with seasonNumber null on finish and fail', async () => {
    const failedPack = torrentCandidate('e', { packScope: 'series' })
    const winningPack = torrentCandidate('d', { packScope: 'series' })
    const jobId = await queueJob({
      episode: [1, 1],
      candidates: [failedPack, winningPack],
    })
    const client = sourcesClient(admin.headers)
    const task = await claim()
    const lease = { jobId, leaseToken: task.leaseToken }
    await client.failDownloadJob({
      ...lease,
      error: 'stalled',
      step: DownloadStep.DOWNLOADING,
    })
    const objectId = await store(task)
    await client.finishDownloadJob({
      ...lease,
      objectId,
      quality: storedQuality(),
    })

    // Visible when looking up any season of the series.
    const rows = await getReleaseHistoryForTarget(ctx.db, {
      kind: 'series',
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: 5,
    })
    const byHash = new Map(rows.map((r) => [r.infoHash, r]))
    expect(byHash.get('e'.repeat(40))).toMatchObject({
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: null,
      status: 'bad',
      failureCount: 1,
      packScope: 'series',
    })
    expect(byHash.get('d'.repeat(40))).toMatchObject({
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: null,
      status: 'good',
      successCount: 1,
      packScope: 'series',
    })
  })

  it('records no raced release when a race loses before any winner', async () => {
    const jobId = await queueJob({
      mode: 'asap',
      candidates: [
        torrentCandidate('1'),
        torrentCandidate('2'),
        torrentCandidate('3'),
        torrentCandidate('4'),
      ],
    })
    const client = sourcesClient(admin.headers)
    const task = await claim()
    await client.failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'no candidate moved any bytes',
      step: DownloadStep.CONNECTING,
    })

    const rows = await getReleaseHistoryForTarget(ctx.db, {
      kind: 'movie',
      tmdbMovieId: MOVIE_TMDB_ID,
    })
    expect(rows).toEqual([])
  })

  it('ignores non-torrent HTTPS candidates for release history', async () => {
    const jobId = await queueJob({ candidates: [candidate(0)] })
    const client = sourcesClient(admin.headers)
    const task = await claim()
    const objectId = await store(task)
    await client.finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      objectId,
      quality: storedQuality(),
    })

    const rows = await getReleaseHistoryForTarget(ctx.db, {
      kind: 'movie',
      tmdbMovieId: MOVIE_TMDB_ID,
    })
    expect(rows).toEqual([])
  })
})

describe('queued sibling episode re-ranking on pack failure', () => {
  function torrentCandidate(
    hexChar: string,
    overrides: Partial<StoredCandidate> = {},
  ): StoredCandidate {
    return {
      sourceId: '00000000-0000-4000-8000-000000000001',
      sourceName: 'Test Source',
      streamTitle: `Torrent ${hexChar}`,
      transport: 'bittorrent',
      infoHash: hexChar.repeat(40),
      trackers: ['udp://tracker.example:80'],
      sizeBytes: 2_000_000,
      packScope: 'season',
      ...overrides,
    }
  }

  it('clears candidates on queued sibling episodes referencing the failed season pack while leaving others and downloading jobs alone', async () => {
    const badPack = torrentCandidate('a', { packScope: 'season' })
    const fallback = torrentCandidate('b', { packScope: 'episode' })
    const unrelated = torrentCandidate('c', { packScope: 'episode' })

    const ep1Id = await queueJob({
      episode: [1, 1],
      priority: 'high',
      candidates: [badPack, fallback],
    })
    const ep2To5Ids = await Promise.all(
      [2, 3, 4, 5].map((ep) =>
        queueJob({
          episode: [1, ep],
          priority: 'medium',
          candidates: [badPack, fallback],
        }),
      ),
    )
    const ep6UnrelatedId = await queueJob({
      episode: [1, 6],
      priority: 'low',
      candidates: [unrelated],
    })
    const ep7DownloadingId = await queueJob({
      episode: [1, 7],
      priority: 'high',
      candidates: [badPack, fallback],
    })

    const client = sourcesClient(admin.headers)
    const ep1Task = await claim()
    expect(ep1Task.jobId).toBe(ep1Id)
    // One pack runs one Download job at a time, so ep7 is set downloading by hand.
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'downloading' })
      .where(eq(cinemaDownloadJobs.id, ep7DownloadingId))

    await client.failDownloadJob({
      jobId: ep1Id,
      leaseToken: ep1Task.leaseToken,
      error: 'stalled',
      step: DownloadStep.DOWNLOADING,
    })

    for (const id of ep2To5Ids) {
      const sibling = await jobRow(id)
      expect(sibling.status).toBe('queued')
      expect(sibling.candidates).toBeNull()
      expect(sibling.attempts).toBe(0)
    }

    const ep6 = await jobRow(ep6UnrelatedId)
    expect(ep6.status).toBe('queued')
    expect(ep6.candidates).toEqual([unrelated])

    const ep7 = await jobRow(ep7DownloadingId)
    expect(ep7.status).toBe('downloading')
    expect(ep7.candidates).toEqual([badPack, fallback])
  })

  // A season pack shared by two queued episodes, with the first one claimed.
  async function claimedSharedPack() {
    const pack = torrentCandidate('a', { packScope: 'season' })
    const fallback = torrentCandidate('b', { packScope: 'episode' })
    const jobId = await queueJob({
      episode: [1, 1],
      priority: 'high',
      candidates: [pack, fallback],
    })
    const siblingId = await queueJob({
      episode: [1, 2],
      priority: 'low',
      candidates: [pack, fallback],
    })
    const task = await claim()
    expect(task.jobId).toBe(jobId)
    return { pack, fallback, jobId, siblingId, task }
  }

  async function seasonHistory() {
    return getReleaseHistoryForTarget(ctx.db, {
      kind: 'series',
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: 1,
    })
  }

  it('requeues a retryable failure on the same candidate without blaming the release', async () => {
    const { pack, fallback, jobId, siblingId, task } = await claimedSharedPack()

    const res = await sourcesClient(admin.headers).failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'gateway unreachable',
      step: DownloadStep.SAVING,
      kind: DownloadFailureKind.RETRYABLE,
    })

    expect(res.next).toBeUndefined()
    expect(await jobRow(jobId)).toMatchObject({
      status: 'queued',
      attempts: 0,
      leaseToken: null,
      candidates: [pack, fallback],
    })
    expect((await jobRow(siblingId)).candidates).toEqual([pack, fallback])
    expect(await seasonHistory()).toEqual([])
    const failed = (await jobEvents(jobId)).at(-1)!
    expect(failed.kind).toBe('attempt_failed')
    expect(failed.details).toMatchObject({
      candidateIndex: 0,
      error: 'gateway unreachable',
      kind: DownloadFailureKind.RETRYABLE,
    })

    const again = await claim()
    expect(again.jobId).toBe(jobId)
    expect(again.location?.location).toMatchObject({
      case: 'torrent',
      value: { infoHash: pack.infoHash },
    })
  })

  it.each([
    ['skipped', DownloadFailureKind.SKIPPED],
    ['wrong audio', DownloadFailureKind.WRONG_AUDIO],
  ])(
    'moves a %s candidate to the next one without blaming the release',
    async (_name, kind) => {
      const { pack, fallback, jobId, siblingId, task } =
        await claimedSharedPack()

      const res = await sourcesClient(admin.headers).failDownloadJob({
        jobId,
        leaseToken: task.leaseToken,
        error: 'not wanted here',
        step: DownloadStep.CONNECTING,
        kind,
      })

      expect(res.next?.leaseToken).toBe(task.leaseToken)
      expect((await jobRow(jobId)).attempts).toBe(1)
      expect((await jobRow(siblingId)).candidates).toEqual([pack, fallback])
      expect(await seasonHistory()).toEqual([])
      expect(
        (await jobEvents(jobId)).find((e) => e.kind === 'attempt_failed')
          ?.details,
      ).toMatchObject({ kind })
    },
  )

  it('counts a failure with no kind against the release', async () => {
    const { jobId, siblingId, task } = await claimedSharedPack()

    await sourcesClient(admin.headers).failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'stalled',
      step: DownloadStep.DOWNLOADING,
    })

    expect((await jobRow(siblingId)).candidates).toBeNull()
    expect(await seasonHistory()).toHaveLength(1)
    expect(
      (await jobEvents(jobId)).find((e) => e.kind === 'attempt_failed')
        ?.details,
    ).toMatchObject({ kind: DownloadFailureKind.RELEASE })
  })

  it('keeps queued sibling episodes when a relay race loses before any winner', async () => {
    const raced1 = torrentCandidate('1', { packScope: 'season' })
    const raced2 = torrentCandidate('2', { packScope: 'season' })
    const raced3 = torrentCandidate('3', { packScope: 'season' })
    const unraced = torrentCandidate('4', { packScope: 'season' })

    const ep1Id = await queueJob({
      episode: [1, 1],
      mode: 'asap',
      candidates: [raced1, raced2, raced3, unraced],
    })
    const ep2Id = await queueJob({
      episode: [1, 2],
      mode: 'when_ready',
      candidates: [raced2],
    })
    const ep3Id = await queueJob({
      episode: [1, 3],
      mode: 'when_ready',
      candidates: [raced3],
    })
    const ep4Id = await queueJob({
      episode: [1, 4],
      mode: 'when_ready',
      candidates: [unraced],
    })

    const client = sourcesClient(admin.headers)
    const task = await claim()
    expect(task.jobId).toBe(ep1Id)

    await client.failDownloadJob({
      jobId: ep1Id,
      leaseToken: task.leaseToken,
      error: 'no candidate moved any bytes',
      step: DownloadStep.CONNECTING,
    })

    expect((await jobRow(ep2Id)).candidates).toEqual([raced2])
    expect((await jobRow(ep3Id)).candidates).toEqual([raced3])
    expect((await jobRow(ep4Id)).candidates).toEqual([unraced])
  })

  it('clears queued episodes across other seasons when a multi-season series pack fails', async () => {
    const seriesPack = torrentCandidate('e', { packScope: 'series' })
    const ep1Id = await queueJob({
      episode: [1, 1],
      priority: 'high',
      candidates: [seriesPack],
    })
    const s1Ep2Id = await queueJob({
      episode: [1, 2],
      priority: 'low',
      candidates: [seriesPack],
    })
    const s2Ep1Id = await queueJob({
      episode: [2, 1],
      priority: 'low',
      candidates: [seriesPack],
    })

    const client = sourcesClient(admin.headers)
    const task = await claim()
    expect(task.jobId).toBe(ep1Id)

    await client.failDownloadJob({
      jobId: ep1Id,
      leaseToken: task.leaseToken,
      error: 'dead swarm',
      step: DownloadStep.CONNECTING,
    })

    expect((await jobRow(s1Ep2Id)).candidates).toBeNull()
    expect((await jobRow(s2Ep1Id)).candidates).toBeNull()
  })
})

describe('one download per torrent', () => {
  function torrent(hexChar: string): StoredCandidate {
    return {
      sourceId: '00000000-0000-4000-8000-000000000001',
      sourceName: 'Test Source',
      streamTitle: `Torrent ${hexChar}`,
      transport: 'bittorrent',
      infoHash: hexChar.repeat(40),
      sizeBytes: 2_000_000,
      packScope: 'season',
    }
  }
  const PACK = torrent('a')
  const OTHER = torrent('b')

  function queueEpisode(
    episode: number,
    candidates: StoredCandidate[],
    options: { mode?: 'when_ready' | 'asap'; priority?: 'high' | 'low' } = {},
  ): Promise<string> {
    return queueJob({ episode: [1, episode], candidates, ...options })
  }

  // The job the next claim hands out, or null when none can start.
  async function claimedJobId(): Promise<string | null> {
    const res = await sourcesClient(admin.headers).claimDownloadJob({})
    return res.task?.jobId ?? null
  }

  async function reportStep(task: DownloadTask, step: DownloadStep) {
    await sourcesClient(admin.headers).reportDownloadProgress({
      jobId: task.jobId,
      leaseToken: task.leaseToken,
      downloadedBytes: 1n,
      step,
    })
  }

  it('claims one episode of a pack, then jobs on other torrents, and the next episode once the download ends', async () => {
    const first = await queueEpisode(1, [PACK])
    // Info hashes match in any letter case.
    const second = await queueEpisode(2, [
      { ...PACK, infoHash: PACK.infoHash!.toUpperCase() },
    ])
    const third = await queueEpisode(3, [PACK])
    const separate = await queueEpisode(4, [OTHER], { priority: 'low' })
    const https = await queueJob({ priority: 'low' })

    const task = await claim()
    expect(task.jobId).toBe(first)
    expect(await claimedJobId()).toBe(separate)
    expect(await claimedJobId()).toBe(https)
    expect(await claimedJobId()).toBeNull()

    await reportStep(task, DownloadStep.DOWNLOADING)
    expect(await claimedJobId()).toBeNull()

    await reportStep(task, DownloadStep.WAITING_FOR_CONVERSION)
    expect(await claimedJobId()).toBe(second)
    expect(await claimedJobId()).toBeNull()
    expect((await jobRow(third)).status).toBe('queued')
  })

  it('hands one pack to one of several claims arriving together', async () => {
    const pack = [
      await queueEpisode(1, [PACK]),
      await queueEpisode(2, [PACK]),
      await queueEpisode(3, [PACK]),
    ]
    const separate = await queueEpisode(4, [OTHER])

    const claimed = await Promise.all(
      Array.from({ length: 4 }, () => claimedJobId()),
    )

    expect(claimed.filter((id) => id !== null).sort()).toEqual(
      [pack[0]!, separate].sort(),
    )
  })

  it('frees the pack when its job is cancelled, handed back, or loses its lease', async () => {
    const client = sourcesClient(admin.headers)
    const first = await queueEpisode(1, [PACK])
    const second = await queueEpisode(2, [PACK])

    const cancelled = await claim()
    expect(cancelled.jobId).toBe(first)
    await client.cancelDownloadJob({ jobId: first })
    const released = await claim()
    expect(released.jobId).toBe(second)

    await client.releaseDownloadJob({
      jobId: second,
      leaseToken: released.leaseToken,
    })
    expect(await claimedJobId()).toBe(second)

    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ leaseExpiresAt: new Date(0) })
      .where(eq(cinemaDownloadJobs.id, second))
    const third = await queueEpisode(3, [PACK])
    await requeueExpiredDownloadJobs(ctx.db, new Date())
    expect(await claimedJobId()).toBe(second)
    expect((await jobRow(third)).status).toBe('queued')
  })

  it('frees the pack when its job fails on it', async () => {
    const first = await queueEpisode(1, [PACK, OTHER])
    const second = await queueEpisode(2, [PACK])
    const task = await claim()

    const failed = await sourcesClient(admin.headers).failDownloadJob({
      jobId: first,
      leaseToken: task.leaseToken,
      error: 'wrong audio',
      kind: DownloadFailureKind.WRONG_AUDIO,
    })

    expect(failed.next?.location?.location.value).toMatchObject({
      infoHash: OTHER.infoHash,
    })
    expect(await claimedJobId()).toBe(second)
  })

  it('starts Play now beside a running download, and Download jobs wait for every torrent it races', async () => {
    const running = await queueEpisode(1, [PACK])
    expect(await claimedJobId()).toBe(running)
    const playNow = await queueEpisode(2, [torrent('c'), PACK, OTHER], {
      mode: 'asap',
    })
    const waiting = await queueEpisode(3, [OTHER])

    const race = await claim()
    expect(race.jobId).toBe(playNow)
    expect(race.race).toHaveLength(3)
    expect(await claimedJobId()).toBeNull()

    await sourcesClient(admin.headers).reportRaceWinner({
      jobId: playNow,
      leaseToken: race.leaseToken,
      candidateIndex: 0,
    })
    expect(await claimedJobId()).toBe(waiting)
  })

  it('puts a Download job back in the queue when it falls back to a busy torrent', async () => {
    const running = await queueEpisode(1, [OTHER])
    const runningTask = await claim()
    expect(runningTask.jobId).toBe(running)
    const fallingBack = await queueEpisode(2, [PACK, OTHER])
    const task = await claim()
    expect(task.jobId).toBe(fallingBack)

    const failed = await sourcesClient(admin.headers).failDownloadJob({
      jobId: fallingBack,
      leaseToken: task.leaseToken,
      error: 'stalled',
      step: DownloadStep.DOWNLOADING,
    })

    expect(failed.next).toBeUndefined()
    expect(await jobRow(fallingBack)).toMatchObject({
      status: 'queued',
      attempts: 1,
      leaseToken: null,
    })
    expect(await eventKinds(fallingBack)).toEqual([
      'claimed',
      'attempt_started',
      'attempt_failed',
    ])
    expect(await claimedJobId()).toBeNull()

    await reportStep(runningTask, DownloadStep.WAITING_FOR_CONVERSION)
    const again = await claim()
    expect(again.jobId).toBe(fallingBack)
    expect(again.location?.location.value).toMatchObject({
      infoHash: OTHER.infoHash,
    })
  })

  it('starts one of two jobs that fall back to the same torrent together', async () => {
    const tasks = []
    for (const [episode, own] of [torrent('c'), torrent('d')].entries()) {
      await queueEpisode(episode + 1, [own, OTHER])
      tasks.push(await claim())
    }

    const results = await Promise.all(
      tasks.map((task) =>
        sourcesClient(admin.headers).failDownloadJob({
          jobId: task.jobId,
          leaseToken: task.leaseToken,
          error: 'wrong audio',
          kind: DownloadFailureKind.WRONG_AUDIO,
        }),
      ),
    )

    expect(results.filter((res) => res.next !== undefined)).toHaveLength(1)
    const statuses = await Promise.all(
      tasks.map(async (task) => (await jobRow(task.jobId)).status),
    )
    expect(statuses.sort()).toEqual(['downloading', 'queued'])
  })

  it('lets a Play now job fall back to a busy torrent', async () => {
    const running = await queueEpisode(1, [OTHER])
    expect(await claimedJobId()).toBe(running)
    const playNow = await queueEpisode(2, [PACK, OTHER], { mode: 'asap' })
    const task = await claim()
    const lease = { jobId: playNow, leaseToken: task.leaseToken }
    const client = sourcesClient(admin.headers)
    await client.reportRaceWinner({ ...lease, candidateIndex: 0 })

    const failed = await client.failDownloadJob({ ...lease, error: 'stalled' })

    expect(failed.next?.location?.location.value).toMatchObject({
      infoHash: OTHER.infoHash,
    })
  })

  it('marks the queued jobs waiting for a torrent, which keep their place', async () => {
    const running = await queueEpisode(1, [PACK])
    const waiting = await queueEpisode(2, [PACK])
    const separate = await queueEpisode(3, [OTHER])
    expect(await claimedJobId()).toBe(running)

    const { jobs } = await sourcesClient(admin.headers).listQueuedDownloadJobs(
      {},
    )

    expect(jobs.map((job) => [job.id, job.waitingForTorrent])).toEqual([
      [waiting, true],
      [separate, false],
    ])
  })
})

describe('PrepareDownloadUpload', () => {
  it('requires a manifest hash and binds the ticket to it', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const client = sourcesClient(admin.headers)
    const lease = { jobId, leaseToken: task.leaseToken, sizeBytes: 10n }
    try {
      expect(await codeOf(client.prepareDownloadUpload(lease))).toBe(
        Code.InvalidArgument,
      )
      expect(
        await codeOf(
          client.prepareDownloadUpload({
            ...lease,
            manifestHash: 'A'.repeat(64),
          }),
        ),
      ).toBe(Code.InvalidArgument)
      const { uploadTicket } = await client.prepareDownloadUpload({
        ...lease,
        manifestHash: TEST_MANIFEST_HASH,
      })
      expect(
        verifyTicket(TEST_ENV.LUMAVAULT_TICKET_SECRET, uploadTicket),
      ).toMatchObject({ kind: 'up', manifestHash: TEST_MANIFEST_HASH })
    } finally {
      await client.cancelDownloadJob({ jobId })
    }
  })
})

describe('storage checks on the upload ticket', () => {
  it('refuses a ticket the pool cannot hold and grants one that fits exactly', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    expect(task.jobId).toBe(jobId)
    const client = sourcesClient(admin.headers)
    const prepare = (sizeBytes: bigint) =>
      client.prepareDownloadUpload({
        jobId,
        leaseToken: task.leaseToken,
        sizeBytes,
        manifestHash: TEST_MANIFEST_HASH,
      })

    // The job's 1000 byte estimate already counts as in flight, so only bytes beyond it need room.
    await createInstanceSettingsIfMissing(ctx.db)
    await ctx.db
      .update(iamInstanceSettings)
      .set({ storageLimitBytes: (await getPoolUsedBytes(ctx, ctx.db)) + 500n })
    try {
      expect(await codeOf(prepare(1501n))).toBe(Code.ResourceExhausted)
      expect(await codeOf(prepare(1500n))).toBe('ok')
    } finally {
      await ctx.db.update(iamInstanceSettings).set({ storageLimitBytes: null })
      await client.cancelDownloadJob({ jobId })
    }
  })
})

describe('room check when claiming', () => {
  const HOUR = 60 * 60 * 1000

  // A job a viewer asked for, whose one candidate advertises sizeBytes.
  async function requestedJob(
    sizeBytes: number,
    options: { tmdbMovieId: number; mode?: 'when_ready' | 'asap' },
  ): Promise<string> {
    const jobId = await queueJob({
      ...options,
      candidates: [{ ...candidate(0), sizeBytes }],
    })
    await ctx.db.insert(cinemaRequests).values({
      userId: viewer.id,
      jobId,
      priority: 'high',
      mode: options.mode ?? 'when_ready',
    })
    return jobId
  }

  // Leaves room for extraBytes more in the pool.
  async function leaveRoom(extraBytes: bigint): Promise<void> {
    await createInstanceSettingsIfMissing(ctx.db)
    await ctx.db.update(iamInstanceSettings).set({
      storageLimitBytes: (await getPoolUsedBytes(ctx, ctx.db)) + extraBytes,
    })
  }

  async function passNotBefore(jobId: string): Promise<void> {
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ notBefore: new Date(Date.now() - 1_000) })
      .where(eq(cinemaDownloadJobs.id, jobId))
  }

  async function claimedJobId(): Promise<string | undefined> {
    const res = await sourcesClient(admin.headers).claimDownloadJob({})
    return res.task?.jobId
  }

  afterEach(async () => {
    await ctx.db.update(iamInstanceSettings).set({ storageLimitBytes: null })
  })

  it('holds a job that does not fit, keeps its place, and claims it once room appears', async () => {
    await leaveRoom(5_000n)
    const big = await requestedJob(10_000, { tmdbMovieId: MOVIE_TMDB_ID })
    const small = await requestedJob(1_000, {
      tmdbMovieId: OTHER_MOVIE_TMDB_ID,
    })

    const before = Date.now()
    expect(await claimedJobId()).toBe(small)
    const held = await jobRow(big)
    expect(held).toMatchObject({ status: 'queued', waitReason: 'low_storage' })
    expect(held.notBefore!.getTime() - before).toBeGreaterThanOrEqual(
      STORAGE_WAIT_RETRY_MS,
    )
    expect((await jobEvents(big)).map((e) => e.kind)).toEqual(['storage_wait'])

    // Skipped until its not-before time, even once there is room.
    await leaveRoom(20_000n)
    expect(await claimedJobId()).toBeUndefined()

    // A newer job of the same priority does not jump ahead of it.
    const newer = await requestedJob(1_000, {
      tmdbMovieId: THIRD_MOVIE_TMDB_ID,
    })
    await passNotBefore(big)
    expect(await claimedJobId()).toBe(big)
    expect(await jobRow(big)).toMatchObject({
      status: 'downloading',
      waitReason: null,
      waitingSince: null,
      notBefore: null,
    })
    expect(await claimedJobId()).toBe(newer)
  })

  it('counts a claimed job as in use, so the next one must fit beside it', async () => {
    await leaveRoom(15_000n)
    const first = await requestedJob(10_000, { tmdbMovieId: MOVIE_TMDB_ID })
    const second = await requestedJob(10_000, {
      tmdbMovieId: OTHER_MOVIE_TMDB_ID,
    })
    expect(await claimedJobId()).toBe(first)
    expect(await claimedJobId()).toBeUndefined()
    expect((await jobRow(second)).waitReason).toBe('low_storage')
  })

  it('does not claim an upgrade while storage is low', async () => {
    await leaveRoom(5_000n)
    const requested = await requestedJob(10_000, { tmdbMovieId: MOVIE_TMDB_ID })
    const upgrade = await queueJob({
      tmdbMovieId: OTHER_MOVIE_TMDB_ID,
      kind: 'upgrade',
      candidates: [{ ...candidate(0), sizeBytes: 1_000 }],
    })

    // The upgrade fits, but the requested job just found storage low.
    expect(await claimedJobId()).toBeUndefined()
    expect((await jobRow(upgrade)).status).toBe('queued')

    await leaveRoom(20_000n)
    await passNotBefore(requested)
    expect(await claimedJobId()).toBe(requested)
    expect(await claimedJobId()).toBe(upgrade)
  })

  it('still claims a re-download while storage is low, so eviction can make room for it', async () => {
    await leaveRoom(5_000n)
    await requestedJob(10_000, { tmdbMovieId: MOVIE_TMDB_ID })
    const redownload = await queueJob({
      tmdbMovieId: OTHER_MOVIE_TMDB_ID,
      kind: 'redownload',
      candidates: [{ ...candidate(0), sizeBytes: 1_000 }],
    })

    // The requested job finds storage low, and the re-download behind it still goes out.
    expect(await claimedJobId()).toBe(redownload)
  })

  it('ends a queued job that has waited 24 hours for room', async () => {
    await leaveRoom(5_000n)
    const jobId = await requestedJob(10_000, { tmdbMovieId: MOVIE_TMDB_ID })
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({
        waitReason: 'low_storage',
        waitingSince: new Date(Date.now() - STORAGE_WAIT_LIMIT_MS - HOUR),
      })
      .where(eq(cinemaDownloadJobs.id, jobId))

    expect(await claimedJobId()).toBeUndefined()
    const job = await jobRow(jobId)
    expect(job).toMatchObject({
      status: 'unavailable',
      attempts: 0,
      waitReason: 'low_storage',
    })
    expect(job.error).toContain('storage stayed full for 24 hours')
    expect((await eventKinds(jobId)).at(-1)).toBe('unavailable')
  })

  it('keeps a re-download waiting for room past 24 hours', async () => {
    await leaveRoom(5_000n)
    const jobId = await queueJob({
      tmdbMovieId: MOVIE_TMDB_ID,
      kind: 'redownload',
      candidates: [{ ...candidate(0), sizeBytes: 10_000 }],
    })
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({
        waitReason: 'low_storage',
        waitingSince: new Date(Date.now() - STORAGE_WAIT_LIMIT_MS - HOUR),
      })
      .where(eq(cinemaDownloadJobs.id, jobId))

    expect(await claimedJobId()).toBeUndefined()
    expect(await jobRow(jobId)).toMatchObject({
      status: 'queued',
      waitReason: 'low_storage',
    })
  })

  it('refuses a Play now job that cannot fit, and its viewer sees there is no space', async () => {
    const account = await makeCinemaViewer('no-space@example.com')
    await leaveRoom(5_000n)
    const jobId = await queueJob({
      tmdbMovieId: MOVIE_TMDB_ID,
      mode: 'asap',
      candidates: [{ ...candidate(0), sizeBytes: 10_000 }],
    })
    await ctx.db.insert(cinemaRequests).values({
      userId: account.id,
      jobId,
      priority: 'high',
      mode: 'asap',
    })

    expect(await claimedJobId()).toBeUndefined()
    const job = await jobRow(jobId)
    expect(job).toMatchObject({ status: 'unavailable', attempts: 0 })
    expect(job.error).toContain('storage is low')
    expect((await eventKinds(jobId)).at(-1)).toBe('unavailable')

    const { requests } = await sourcesClient(account.headers).listMyRequests({})
    expect(requests.map((r) => r.step)).toEqual([ViewerStep.NO_SPACE])
    const wire = JSON.stringify(requests, (_key, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    )
    expect(wire).not.toMatch(/Test Source|Stream|torrent/i)
  })
})
