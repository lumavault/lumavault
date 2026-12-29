// A fake downloader working a job end to end with a Downloader API key, the way
// services/downloader calls the API, against a running Gateway.
import type { DescService } from '@bufbuild/protobuf'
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
  QualityPreset,
  VideoCodec,
  VideoRange,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { App, IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { generateApiKey } from '#/auth/api-keys.js'
import { API_KEY_HEADER, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { REQUEST_ID_HEADER } from '#/constants.js'
import { listVideoVariantsByMediaFileId } from '#/data/cinema/video-variant/get-video-variant.js'
import { createApiKey } from '#/data/iam/api-key/create-api-key.js'
import { user } from '#/db/schemas/auth.js'
import { cinemaSubtitleTracks } from '#/db/schemas/cinema.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { API_KEY_KIND_DOWNLOADER } from '#/iam/constants.js'
import { createStorageGateway } from '#/lib/storage-gateway.js'
import { createTmdbClient } from '#/lib/tmdb/index.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import {
  appDataHooks,
  loadModules,
  type ModuleContext,
} from '#/server/modules.js'
import { newApiKeyRow } from '#test/support/api-keys.js'
import { createTestContext, signUp, TEST_ENV } from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { startTestGateway, type TestGateway } from '#test/support/gateway.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const MOVIE_TMDB_ID = 603
const SAMPLE_VTT = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.500\nHello, world.\n'

let database: TestDatabase
let gw: TestGateway
let ctx: ModuleContext
let app: Hono
let downloaderKey: Headers

function client<S extends DescService>(
  service: S,
  headers: Headers,
): Client<S> {
  return createClient(
    service,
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

// The start of an MP4 file, enough for the container check.
function mp4Bytes(): Uint8Array {
  const buf = new Uint8Array(64)
  const view = new DataView(buf.buffer)
  view.setUint32(0, 24, false)
  buf.set(Buffer.from('ftypisom', 'ascii'), 4)
  buf.set(Buffer.from('isomavc1', 'ascii'), 16)
  return buf
}

beforeAll(async () => {
  ;[database, gw] = await Promise.all([
    createTestDatabase(),
    startTestGateway({ LUMAVAULT_LOG_LEVEL: 'debug' }),
  ])
  const tmdb = {
    ...createTmdbClient({ apiKey: 'unused' }),
    async getMovie(id: number) {
      return {
        tmdbId: id,
        title: 'The Matrix',
        overview: '',
        releaseYear: 1999,
        releaseDate: '1999-03-31',
        runtimeMinutes: 136,
        posterPath: null,
        backdropPath: null,
        originalLanguage: null,
      }
    },
  }
  const modules = await loadModules()
  ctx = createTestContext(database, {
    env: { LUMAVAULT_GATEWAY_URL: gw.baseUrl },
    apps: appDataHooks(modules),
    gateway: createStorageGateway({
      baseUrl: gw.baseUrl,
      serviceKey: TEST_ENV.LUMAVAULT_SERVICE_KEY,
    }),
    tmdb,
  })
  app = createApp(ctx, modules)

  const owner = await signUp(ctx, 'root@example.com')
  await ctx.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, owner.id))
  const { key, shortId, keyHash } = generateApiKey()
  await createApiKey(
    ctx.db,
    newApiKeyRow(owner.id, {
      keyHash,
      shortId,
      kind: API_KEY_KIND_DOWNLOADER,
    }),
  )
  downloaderKey = new Headers({ [API_KEY_HEADER]: key })
}, 120_000)

afterAll(async () => {
  gw?.stop()
  await database?.drop()
})

describe('a downloader signed in with a Downloader key', () => {
  it('keeps its own request id through the API and onto the Gateway', async () => {
    const iam = client(IamService, downloaderKey)
    // Upload checks reuse a recent disk report, so move the clock past it to reach the Gateway.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 60_000)
    let echoed: string | null = null
    try {
      const reserved = await iam.prepareUpload(
        {
          app: App.CINEMA,
          sizeBytes: 10n,
          sharedLibrary: true,
          manifestHash: 'a'.repeat(64),
        },
        {
          headers: { [REQUEST_ID_HEADER]: 'downloader-req-1' },
          onHeader: (h) => {
            echoed = h.get(REQUEST_ID_HEADER)
          },
        },
      )
      await iam.cancelUpload({ reservationId: reserved.reservationId })
    } finally {
      vi.useRealTimers()
    }
    expect(echoed).toBe('downloader-req-1')
    await vi.waitFor(() =>
      expect(
        gw
          .logLines()
          .some((l) => l.includes('"request_id":"downloader-req-1"')),
      ).toBe(true),
    )
  })

  it('claims, stores, finishes a movie, and attaches a subtitle track', async () => {
    const sources = client(CinemaSourcesService, downloaderKey)
    const iam = client(IamService, downloaderKey)
    const cinema = client(CinemaService, downloaderKey)
    const sdk = new LumaVaultClient({ baseUrl: gw.baseUrl })

    const [job] = await ctx.db
      .insert(cinemaDownloadJobs)
      .values({
        tmdbMovieId: MOVIE_TMDB_ID,
        displayTitle: 'The Matrix',
        priority: 'high',
        mode: 'when_ready',
        candidates: [
          {
            sourceId: '00000000-0000-4000-8000-000000000001',
            sourceName: 'Test Source',
            streamTitle: 'Stream 0',
            transport: 'https',
            httpsUrl: 'https://cdn.example.com/0.mp4',
            sizeBytes: 1000,
          },
        ],
      })
      .returning()

    const { task } = await sources.claimDownloadJob({})
    expect(task?.jobId).toBe(job!.id)
    const lease = { jobId: job!.id, leaseToken: task!.leaseToken }

    await sources.reportDownloadProgress({
      ...lease,
      downloadedBytes: 500n,
      totalBytes: 1000n,
    })

    const { copies } = await sources.planCopies({
      ...lease,
      video: {
        width: 1920,
        height: 1080,
        codec: VideoCodec.H264,
        range: VideoRange.SDR,
        bitrate: 8_000_000n,
      },
    })
    expect(copies.map((copy) => copy.kind)).toEqual([
      CopyKind.H264_720P,
      CopyKind.H264_480P,
    ])

    const store = async (bytes: Uint8Array) => {
      const prepared = await sdk.prepareUpload(bytes)
      const { uploadTicket } = await sources.prepareDownloadUpload({
        ...lease,
        sizeBytes: BigInt(bytes.byteLength),
        manifestHash: prepared.manifestHash,
      })
      const stored = await sdk.upload(prepared, {
        namespace: Namespace.CINEMA,
        filename: 'download.mp4',
        mimeType: 'video/mp4',
        ticket: uploadTicket,
      })
      return stored.id
    }
    const videoId = await store(mp4Bytes())
    const audioId = await store(mp4Bytes())
    const { mediaFileId } = await sources.finishDownloadJob({
      ...lease,
      filename: 'download.mp4',
      hlsVideoObjectId: videoId,
      audioTracks: [
        { streamIndex: 1, codec: 'aac', channels: 2, objectId: audioId },
      ],
      quality: {
        height: 1080,
        videoCodec: VideoCodec.H264,
        durationMs: 8_160_000n,
        matchedPreset: QualityPreset.QUALITY_PRESET_1080P,
      },
    })
    const variants = await listVideoVariantsByMediaFileId(ctx.db, mediaFileId)
    expect(variants.map((v) => v.objectId)).toEqual([videoId])

    // Subtitles go up as shared-library Cinema uploads, then attach to the file.
    const vtt = new TextEncoder().encode(SAMPLE_VTT)
    const preparedVtt = await sdk.prepareUpload(vtt)
    const reserved = await iam.prepareUpload({
      app: App.CINEMA,
      sizeBytes: BigInt(vtt.byteLength),
      sharedLibrary: true,
      manifestHash: preparedVtt.manifestHash,
    })
    const subtitle = await sdk.upload(preparedVtt, {
      namespace: Namespace.CINEMA,
      filename: 'download.en.vtt',
      mimeType: 'text/vtt',
      ticket: reserved.uploadTicket,
    })
    await cinema.addSubtitleTrack({
      mediaFileId,
      reservationId: reserved.reservationId,
      objectId: subtitle.id,
      language: 'eng',
      label: 'English',
      isDefault: true,
      isForced: false,
    })
    const tracks = await ctx.db
      .select()
      .from(cinemaSubtitleTracks)
      .where(eq(cinemaSubtitleTracks.mediaFileId, mediaFileId))
    expect(tracks).toHaveLength(1)

    // A subtitle the downloader gives up on releases its reservation.
    const abandoned = await iam.prepareUpload({
      app: App.CINEMA,
      sizeBytes: BigInt(vtt.byteLength),
      sharedLibrary: true,
      manifestHash: preparedVtt.manifestHash,
    })
    await iam.cancelUpload({ reservationId: abandoned.reservationId })
  })

  it('cannot reach the admin RPCs beside them', async () => {
    const sources = client(CinemaSourcesService, downloaderKey)
    const calls: (() => Promise<unknown>)[] = [
      () => sources.listDownloadJobs({}),
      async () => {
        for await (const _ of sources.watchDownloadStats({})) {
          break
        }
      },
    ]
    for (const call of calls) {
      try {
        await call()
        expect.fail('expected the call to be refused')
      } catch (err) {
        expect(ConnectError.from(err).code).toBe(Code.PermissionDenied)
      }
    }
  })
})
