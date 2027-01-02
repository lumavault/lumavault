import { randomUUID } from 'node:crypto'
import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { QualityTier } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  CopyKind,
  EvictionFactorKind,
  StoredAudioKind,
  VideoCodec,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { getEvictionFiles } from '#/data/cinema/eviction/get-eviction-files.js'
import { getMediaFileById } from '#/data/cinema/media-file/get-media-file.js'
import type { CopyKindValue } from '#/data/cinema/media-file/types.js'
import { createVideoVariant } from '#/data/cinema/video-variant/create-video-variant.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaAudioTracks,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaObjectLayouts,
  cinemaSubtitleTracks,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import {
  cinemaDownloadJobs,
  type StoredCandidate,
} from '#/db/schemas/cinema/requests.js'
import { cinemaEvictions } from '#/db/schemas/cinema/storage.js'
import {
  iamObjectClaims,
  iamSharedLibraryCaps,
  iamUploadReservations,
} from '#/db/schemas/iam.js'
import type { StorageGateway, StoredObject } from '#/lib/storage-gateway.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import {
  appDataHooks,
  loadModules,
  type ModuleContext,
} from '#/server/modules.js'
import {
  APP_NAMESPACE,
  claimServerObject,
  finishUpload,
  reserveUpload,
  storeServerObject,
} from '#/services/quotas/index.js'
import { auditDuring } from '#test/support/audit.js'
import {
  addEpisode,
  claimObject,
  releaseObject,
} from '#test/support/cinema-objects.js'
import {
  createTestContext,
  signUp,
  type TestUser,
} from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { ROOMY_DISK } from '#test/support/gateway.js'
import { iamClient, TEST_MANIFEST_HASH } from '#test/support/rpc.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

/** An in-memory Gateway: tests commit objects by adding them here. */
class FakeGateway implements StorageGateway {
  objects = new Map<string, StoredObject>()

  commit(app: 'cinema' | 'arcade', sizeBytes: bigint): string {
    const id = randomUUID()
    this.objects.set(id, {
      id,
      namespace: APP_NAMESPACE[app],
      sizeBytes,
      sha256Digest: '0'.repeat(64),
      mimeType: '',
      filename: '',
      createdAt: new Date(),
    })
    return id
  }

  async stat(objectId: string) {
    return this.objects.get(objectId) ?? null
  }

  async readHead(objectId: string) {
    return this.objects.has(objectId) ? new Uint8Array(0) : null
  }

  async upload(input: {
    bytes: Uint8Array
    namespace: number
    filename: string
    mimeType: string
  }): Promise<StoredObject> {
    const id = randomUUID()
    const stored: StoredObject = {
      id,
      namespace: input.namespace,
      sizeBytes: BigInt(input.bytes.byteLength),
      sha256Digest: '0'.repeat(64),
      mimeType: input.mimeType,
      filename: input.filename,
      createdAt: new Date(),
    }
    this.objects.set(id, stored)
    return stored
  }

  async delete(objectId: string) {
    this.objects.delete(objectId)
  }

  async setThumbnail() {}

  async listObjects(): Promise<never> {
    throw new Error('not used')
  }
  async runGarbageCollection() {
    return 0
  }
  async previewGarbageCollection(): Promise<never> {
    throw new Error('not used')
  }
  async getLastGarbageCollection() {
    return undefined
  }
  async getDiskUsage() {
    return ROOMY_DISK
  }
}

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let gateway: FakeGateway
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

async function storage() {
  const { storage } = await sourcesClient(superAdmin.headers).getLibraryStorage(
    {},
  )
  return {
    cap: storage?.capBytes,
    stored: storage?.storedBytes,
    handUploads: storage?.handUploadsInFlightBytes,
    downloads: storage?.downloadsInFlightBytes,
  }
}

/** Reserves and finishes a shared upload of sizeBytes, as the Portal does for a hand upload. */
async function handUpload(
  appName: 'cinema' | 'arcade',
  sizeBytes: bigint,
): Promise<string> {
  const { reservationId } = await reserveUpload(ctx, {
    userId: superAdmin.id,
    app: appName,
    sizeBytes,
    billing: { kind: 'shared' },
  })
  const objectId = gateway.commit(appName, sizeBytes)
  await finishUpload(ctx, {
    userId: superAdmin.id,
    reservationId,
    objectId,
  })
  return objectId
}

function prepareSharedUpload(sizeBytes: bigint) {
  return iamClient(app, superAdmin.headers).prepareUpload({
    app: App.CINEMA,
    sizeBytes,
    sharedLibrary: true,
    manifestHash: TEST_MANIFEST_HASH,
  })
}

function candidate(sizeBytes?: number): StoredCandidate {
  return {
    sourceId: '00000000-0000-4000-8000-000000000001',
    sourceName: 'Test Source',
    streamTitle: 'Stream',
    transport: 'https',
    httpsUrl: 'https://cdn.example.com/a.mp4',
    ...(sizeBytes === undefined ? {} : { sizeBytes }),
  }
}

let nextTmdbId = 1

async function downloadingJob(options: {
  candidates: StoredCandidate[]
  attempts?: number
  totalBytes?: bigint
}): Promise<string> {
  const [row] = await ctx.db
    .insert(cinemaDownloadJobs)
    .values({
      tmdbMovieId: nextTmdbId++,
      displayTitle: 'Some title',
      priority: 'high',
      status: 'downloading',
      candidates: options.candidates,
      attempts: options.attempts ?? 0,
      totalBytes: options.totalBytes ?? null,
    })
    .returning({ id: cinemaDownloadJobs.id })
  return row!.id
}

beforeAll(async () => {
  database = await createTestDatabase()
  gateway = new FakeGateway()
  const modules = await loadModules()
  ctx = createTestContext(database, { gateway, apps: appDataHooks(modules) })
  app = createApp(ctx, modules)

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
  await ctx.db.delete(cinemaEvictions)
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(iamObjectClaims)
  await ctx.db.delete(iamUploadReservations)
  await ctx.db.delete(iamSharedLibraryCaps)
})

describe('library usage', () => {
  it('counts stored art, subtitles, and videos by their sizes', async () => {
    expect(await storage()).toEqual({
      cap: undefined,
      stored: 0n,
      handUploads: 0n,
      downloads: 0n,
    })

    await storeServerObject(ctx, {
      app: 'cinema',
      bytes: new Uint8Array(30),
      filename: 'poster.jpg',
      mimeType: 'image/jpeg',
    })
    await handUpload('cinema', 200n)
    await handUpload('cinema', 5000n)
    expect((await storage()).stored).toBe(5230n)
  })

  it('leaves out Arcade, household, and released objects', async () => {
    await handUpload('arcade', 100n)
    await ctx.db.insert(iamObjectClaims).values({
      objectId: randomUUID(),
      app: 'cinema',
      bytes: 70n,
      releasedAt: new Date(),
    })
    expect((await storage()).stored).toBe(0n)
  })

  it('adds a pending hand upload until it finishes', async () => {
    const { reservationId } = await reserveUpload(ctx, {
      userId: superAdmin.id,
      app: 'cinema',
      sizeBytes: 800n,
      billing: { kind: 'shared' },
    })
    expect(await storage()).toMatchObject({ stored: 0n, handUploads: 800n })

    const objectId = gateway.commit('cinema', 750n)
    await finishUpload(ctx, { userId: superAdmin.id, reservationId, objectId })
    expect(await storage()).toMatchObject({ stored: 750n, handUploads: 0n })
  })

  it('adds a downloading job by its reported total, else its candidate size', async () => {
    await downloadingJob({ candidates: [candidate(400)] })
    await downloadingJob({
      candidates: [candidate(100), candidate(300)],
      attempts: 1,
    })
    await downloadingJob({
      candidates: [candidate(999)],
      totalBytes: 600n,
    })
    await downloadingJob({ candidates: [candidate()] })
    expect((await storage()).downloads).toBe(1300n)
  })

  it('counts a finished download once', async () => {
    const jobId = await downloadingJob({
      candidates: [candidate(900)],
      totalBytes: 1000n,
    })
    expect(await storage()).toMatchObject({ stored: 0n, downloads: 1000n })

    const objectId = gateway.commit('cinema', 1000n)
    await ctx.db.transaction(async (tx) => {
      await claimServerObject(tx, { app: 'cinema', objectId, bytes: 1000n })
      const [movie] = await tx
        .insert(cinemaMovies)
        .values({ tmdbId: 4242, title: 'A movie', overview: '' })
        .returning()
      const [file] = await tx
        .insert(cinemaMediaFiles)
        .values({ filename: 'a.mp4', movieId: movie!.id })
        .returning()
      await createVideoVariant(tx, file!.id, objectId)
      await tx
        .update(cinemaDownloadJobs)
        .set({ status: 'ready', mediaFileId: file!.id })
        .where(eq(cinemaDownloadJobs.id, jobId))
    })
    expect(await storage()).toMatchObject({ stored: 1000n, downloads: 0n })
  })
})

describe('the cap', () => {
  it('sets and clears the cap', async () => {
    const client = sourcesClient(superAdmin.headers)
    const set = await client.setLibraryStorageCap({ capBytes: 5000n })
    expect(set.storage?.capBytes).toBe(5000n)
    expect((await storage()).cap).toBe(5000n)

    const cleared = await client.setLibraryStorageCap({})
    expect(cleared.storage?.capBytes).toBeUndefined()
    expect((await storage()).cap).toBeUndefined()
  })

  it('refuses a hand upload that would pass the cap', async () => {
    await sourcesClient(superAdmin.headers).setLibraryStorageCap({
      capBytes: 1000n,
    })
    await handUpload('cinema', 300n)
    await downloadingJob({ candidates: [candidate(200)] })
    await prepareSharedUpload(100n)

    // 300 stored, 200 downloading, and 100 reserved leave room for exactly 400 more.
    expect(await codeOf(prepareSharedUpload(401n))).toBe(Code.ResourceExhausted)
    expect(await codeOf(prepareSharedUpload(400n))).toBe('ok')
    expect(await codeOf(prepareSharedUpload(1n))).toBe(Code.ResourceExhausted)
  })

  it('allows exactly as many parallel hand uploads as fit', async () => {
    await sourcesClient(superAdmin.headers).setLibraryStorageCap({
      capBytes: 1000n,
    })
    const results = await Promise.all(
      Array.from({ length: 15 }, () => codeOf(prepareSharedUpload(100n))),
    )
    expect(results.filter((r) => r === 'ok')).toHaveLength(10)
    expect((await storage()).handUploads).toBe(1000n)
  })

  it('refuses nothing with no cap set, and never limits Arcade', async () => {
    expect(await codeOf(prepareSharedUpload(10n ** 15n))).toBe('ok')

    await sourcesClient(superAdmin.headers).setLibraryStorageCap({
      capBytes: 0n,
    })
    expect(await codeOf(prepareSharedUpload(1n))).toBe(Code.ResourceExhausted)
    expect(
      await codeOf(
        reserveUpload(ctx, {
          userId: superAdmin.id,
          app: 'arcade',
          sizeBytes: 10n ** 12n,
          billing: { kind: 'shared' },
        }),
      ),
    ).toBe('ok')
  })

  it('audits the cap change, and not a refused one', async () => {
    const client = sourcesClient(superAdmin.headers)
    await client.setLibraryStorageCap({ capBytes: 7000n })
    const rows = await auditDuring(
      ctx.db,
      'instance.library_cap_set',
      async () => {
        await client.setLibraryStorageCap({})
        expect(
          await codeOf(client.setLibraryStorageCap({ capBytes: 2n ** 63n })),
        ).toBe(Code.InvalidArgument)
      },
    )
    expect(rows).toEqual([
      expect.objectContaining({
        actorUserId: superAdmin.id,
        targetType: 'app',
        targetId: 'cinema',
        before: { capBytes: '7000' },
        after: { capBytes: null },
      }),
    ])
  })

  it('rejects a cap too large for Postgres', async () => {
    expect(
      await codeOf(
        sourcesClient(superAdmin.headers).setLibraryStorageCap({
          capBytes: 2n ** 63n,
        }),
      ),
    ).toBe(Code.InvalidArgument)
  })
})

describe('access', () => {
  it('is Super-Admin only', async () => {
    const client = sourcesClient(viewer.headers)
    expect(await codeOf(client.getLibraryStorage({}))).toBe(
      Code.PermissionDenied,
    )
    expect(await codeOf(client.setLibraryStorageCap({ capBytes: 1n }))).toBe(
      Code.PermissionDenied,
    )
    expect(await codeOf(client.listEvictions({}))).toBe(Code.PermissionDenied)
  })
})

describe('evictions', () => {
  it('lists evictions newest first, with targets for titles still in the catalog', async () => {
    const [movie] = await ctx.db
      .insert(cinemaMovies)
      .values({ tmdbId: 603, title: 'The Matrix' })
      .returning()
    const lastActivityAt = new Date('2026-01-01T00:00:00Z')
    await ctx.db.insert(cinemaEvictions).values([
      {
        movieId: movie!.id,
        displayTitle: 'The Matrix',
        sizeBytes: 5000n,
        lastActivityAt,
        keepScore: 0,
        factors: [],
        evictedAt: new Date('2026-03-02T00:00:00Z'),
      },
      {
        displayTitle: 'Gone S01E01',
        sizeBytes: 700n,
        lastActivityAt,
        keepScore: 0,
        factors: [],
        evictedAt: new Date('2026-03-01T00:00:00Z'),
      },
    ])

    const client = sourcesClient(superAdmin.headers)
    const first = await client.listEvictions({ pageSize: 1 })
    expect(first.evictions).toHaveLength(1)
    expect(first.evictions[0]).toMatchObject({
      displayTitle: 'The Matrix',
      sizeBytes: 5000n,
      target: { target: { case: 'tmdbMovieId', value: 603 } },
    })
    expect(first.nextPageToken).not.toBe('')

    const second = await client.listEvictions({
      pageSize: 1,
      pageToken: first.nextPageToken,
    })
    expect(second.evictions).toHaveLength(1)
    expect(second.evictions[0]?.displayTitle).toBe('Gone S01E01')
    expect(second.evictions[0]?.target).toBeUndefined()
    expect(second.nextPageToken).toBe('')
  })

  it('searches evicted titles across every page', async () => {
    const lastActivityAt = new Date('2026-01-01T00:00:00Z')
    await ctx.db.insert(cinemaEvictions).values(
      ['Heat', 'Dune', 'Dune Part Two'].map((displayTitle, index) => ({
        displayTitle,
        sizeBytes: 100n,
        lastActivityAt,
        keepScore: 0,
        factors: [],
        evictedAt: new Date(Date.UTC(2026, 2, 1 + index)),
      })),
    )
    const client = sourcesClient(superAdmin.headers)
    const first = await client.listEvictions({ query: 'dune', pageSize: 1 })
    expect(first.evictions.map((e) => e.displayTitle)).toEqual([
      'Dune Part Two',
    ])
    const second = await client.listEvictions({
      query: 'dune',
      pageSize: 1,
      pageToken: first.nextPageToken,
    })
    expect(second.evictions.map((e) => e.displayTitle)).toEqual(['Dune'])
    expect(second.nextPageToken).toBe('')
  })

  it('returns the keep score and its factors', async () => {
    const lastActivityAt = new Date('2026-01-01T00:00:00Z')
    await ctx.db.insert(cinemaEvictions).values({
      displayTitle: 'Scored',
      sizeBytes: 100n,
      lastActivityAt,
      evictedAt: new Date('2026-03-02T00:00:00Z'),
      keepScore: 0.25,
      factors: [
        { kind: 'plays', value: 0.5 },
        { kind: 'fair_share', value: -0.25 },
      ],
    })

    const { evictions } = await sourcesClient(superAdmin.headers).listEvictions(
      {},
    )
    expect(evictions[0]).toMatchObject({
      displayTitle: 'Scored',
      keepScore: 0.25,
      factors: [
        { kind: EvictionFactorKind.PLAYS, value: 0.5 },
        { kind: EvictionFactorKind.FAIR_SHARE, value: -0.25 },
      ],
    })
  })
})

describe('quality copies', () => {
  const H264_1080P = { codec: 'avc1.640028', width: 1920, height: 800 }
  const H264_720P = { codec: 'avc1.64001f', width: 1280, height: 534 }
  const HEVC_4K = { codec: 'hvc1.2.4.L153.B0', width: 3840, height: 1600 }
  const DOLBY_VISION_5 = { codec: 'dvh1.05.06', width: 3840, height: 2160 }

  type Layout = typeof H264_1080P

  // Files are listed newest first, so each one is added a minute before the last.
  let addedAt: number

  beforeEach(() => {
    addedAt = Date.now()
  })

  /** A file whose first video is the original and the rest copies; null has no saved layout. */
  async function addFile(
    match: { movieId: string } | { episodeId: string } | null,
    videos: { bytes: bigint; layout: Layout | null }[],
    failedCopyKinds: CopyKindValue[] = [],
  ): Promise<string> {
    const [file] = await ctx.db
      .insert(cinemaMediaFiles)
      .values({
        filename: 'video.mkv',
        failedCopyKinds,
        addedAt: new Date((addedAt -= 60_000)),
        ...match,
      })
      .returning()
    for (const [index, { bytes, layout }] of videos.entries()) {
      const objectId = await claimObject(database, bytes)
      await ctx.db.insert(cinemaVideoVariants).values({
        mediaFileId: file!.id,
        objectId,
        createdAt: new Date(addedAt + index * 1000),
      })
      if (layout) {
        await ctx.db.insert(cinemaObjectLayouts).values({
          objectId,
          sizeBytes: Number(bytes),
          ...layout,
          videoRange: 'sdr',
          fragments: [],
        })
      }
    }
    return file!.id
  }

  async function movie(title: string, releaseYear?: number) {
    const [row] = await ctx.db
      .insert(cinemaMovies)
      .values({ tmdbId: nextTmdbId++, title, releaseYear })
      .returning()
    return { movieId: row!.id }
  }

  it('answers with nothing for an empty library', async () => {
    const stats = await sourcesClient(superAdmin.headers).getCopyStats({})
    expect(stats).toMatchObject({
      waitingTitles: 0,
      uncheckedTitles: 0,
      copyBytes: 0n,
      failed: [],
      dolbyVision5Titles: [],
      stereoFallbackWaitingTracks: 0,
      stereoFallbackFailedTracks: 0,
    })
  })

  it('counts waiting, unread, failed and Dolby Vision 5 titles, and copy bytes', async () => {
    const { episode } = await addEpisode(database, 700, 2)
    const original = { bytes: 5000n, layout: H264_1080P }
    // Waiting: no copies yet, and one of two made.
    await addFile(await movie('Waiting'), [original])
    await addFile(await movie('Half done'), [
      original,
      { bytes: 700n, layout: H264_720P },
    ])
    // Unread: its copy still counts toward the bytes.
    await addFile(await movie('Unread copy'), [
      original,
      { bytes: 40n, layout: null },
    ])
    // Failed, one with nothing left to make and one that still waits.
    await addFile(
      await movie('Dune', 2021),
      [original],
      ['h264_720p', 'h264_480p'],
    )
    await addFile({ episodeId: episode.id }, [original], ['h264_480p'])
    await addFile(await movie('Dolby', 2022), [
      { bytes: 9000n, layout: DOLBY_VISION_5 },
    ])
    // An unmatched file never gets copies.
    await addFile(null, [original])

    const stats = await sourcesClient(superAdmin.headers).getCopyStats({})
    expect(stats.waitingTitles).toBe(3)
    expect(stats.uncheckedTitles).toBe(1)
    expect(stats.copyBytes).toBe(740n)
    expect(stats.failed).toMatchObject([
      {
        displayTitle: 'Dune (2021)',
        kinds: [CopyKind.H264_720P, CopyKind.H264_480P],
      },
      { displayTitle: 'Series 700 S01E02', kinds: [CopyKind.H264_480P] },
    ])
    expect(stats.dolbyVision5Titles).toEqual(['Dolby (2022)'])
  })

  it('counts the tracks waiting for a stereo fallback apart from those that cannot get one', async () => {
    const surround = async (mediaFileId: string, streamIndex: number) => ({
      mediaFileId,
      streamIndex,
      codec: 'eac3',
      channels: 6,
      objectId: await claimObject(database, 300n),
    })
    const matched = await addFile(await movie('Surround'), [])
    const unmatched = await addFile(null, [])
    await ctx.db.insert(cinemaAudioTracks).values([
      // Waiting. The downloader is handed tracks of unmatched files too.
      await surround(matched, 1),
      await surround(unmatched, 1),
      { ...(await surround(matched, 2)), stereoFallbackFailed: true },
      // Neither: one has its fallback, one is stereo, one is not stored.
      {
        ...(await surround(matched, 3)),
        stereoFallbackObjectId: await claimObject(database, 50n),
      },
      { ...(await surround(matched, 4)), channels: 2 },
      { ...(await surround(matched, 5)), objectId: null },
    ])

    const stats = await sourcesClient(superAdmin.headers).getCopyStats({})
    expect(stats.stereoFallbackWaitingTracks).toBe(2)
    expect(stats.stereoFallbackFailedTracks).toBe(1)
  })

  it('breaks a file down to the size eviction and the library list use', async () => {
    const fileId = await addFile(await movie('Breakdown'), [
      { bytes: 9000n, layout: HEVC_4K },
      { bytes: 3000n, layout: H264_1080P },
      { bytes: 1000n, layout: null },
    ])
    await ctx.db.insert(cinemaAudioTracks).values([
      {
        mediaFileId: fileId,
        streamIndex: 1,
        language: 'en',
        codec: 'eac3',
        channels: 6,
        stereoFallbackObjectId: await claimObject(database, 50n),
        aacFallbackObjectId: await claimObject(database, 100n),
        objectId: await claimObject(database, 300n),
      },
      {
        mediaFileId: fileId,
        streamIndex: 2,
        label: 'Commentary',
        codec: 'aac',
        objectId: await claimObject(database, 200n),
      },
    ])
    const released = await claimObject(database, 77n)
    await releaseObject(database, released)
    await ctx.db.insert(cinemaSubtitleTracks).values([
      {
        mediaFileId: fileId,
        language: 'es',
        isForced: true,
        objectId: await claimObject(database, 5n),
      },
      { mediaFileId: fileId, language: 'fr', objectId: released },
    ])

    const { totalBytes, objects } = await sourcesClient(
      superAdmin.headers,
    ).getMediaFileStorage({ mediaFileId: fileId })

    expect(objects.map((o) => [o.sizeBytes, o.object])).toMatchObject([
      [
        9000n,
        {
          case: 'video',
          value: {
            isCopy: false,
            codec: VideoCodec.HEVC,
            tier: QualityTier.QUALITY_TIER_4K,
          },
        },
      ],
      [
        3000n,
        {
          case: 'video',
          value: {
            isCopy: true,
            codec: VideoCodec.H264,
            tier: QualityTier.QUALITY_TIER_1080P,
          },
        },
      ],
      [
        1000n,
        {
          case: 'video',
          value: {
            isCopy: true,
            codec: VideoCodec.UNSPECIFIED,
            tier: QualityTier.QUALITY_TIER_UNSPECIFIED,
          },
        },
      ],
      [
        300n,
        {
          case: 'audio',
          value: {
            language: 'en',
            codec: 'eac3',
            channels: 6,
            kind: StoredAudioKind.TRACK,
          },
        },
      ],
      [
        100n,
        {
          case: 'audio',
          value: { language: 'en', kind: StoredAudioKind.AAC_FALLBACK },
        },
      ],
      [
        50n,
        {
          case: 'audio',
          value: { language: 'en', kind: StoredAudioKind.STEREO_FALLBACK },
        },
      ],
      [
        200n,
        {
          case: 'audio',
          value: {
            language: '',
            label: 'Commentary',
            kind: StoredAudioKind.TRACK,
          },
        },
      ],
      [5n, { case: 'subtitle', value: { language: 'es', isForced: true } }],
    ])
    expect(totalBytes).toBe(13655n)
    const [evictionFile] = await getEvictionFiles(ctx.db, new Date(0))
    expect(evictionFile?.sizeBytes).toBe(totalBytes)
    expect((await getMediaFileById(ctx.db, fileId))?.sizeBytes).toBe(totalBytes)
  })

  it('still tells copies from the original while a delete is half done', async () => {
    const admin = sourcesClient(superAdmin.headers)
    const mediaFileId = await addFile(await movie('Half deleted'), [
      { bytes: 9000n, layout: HEVC_4K },
      { bytes: 3000n, layout: H264_1080P },
    ])
    const variants = await ctx.db
      .select()
      .from(cinemaVideoVariants)
      .where(eq(cinemaVideoVariants.mediaFileId, mediaFileId))
      .orderBy(cinemaVideoVariants.createdAt)

    await releaseObject(database, variants[0]!.objectId)
    const halfDone = await admin.getMediaFileStorage({ mediaFileId })
    expect(halfDone.totalBytes).toBe(3000n)
    expect(halfDone.objects.map((o) => o.object)).toMatchObject([
      { case: 'video', value: { isCopy: true } },
    ])

    await releaseObject(database, variants[1]!.objectId)
    expect(await admin.getMediaFileStorage({ mediaFileId })).toMatchObject({
      totalBytes: 0n,
      objects: [],
    })
  })

  it('fails with NOT_FOUND for a missing file and refuses other viewers', async () => {
    const admin = sourcesClient(superAdmin.headers)
    for (const mediaFileId of [randomUUID(), 'not-a-uuid', '']) {
      expect(await codeOf(admin.getMediaFileStorage({ mediaFileId }))).toBe(
        Code.NotFound,
      )
    }
    const other = sourcesClient(viewer.headers)
    expect(await codeOf(other.getCopyStats({}))).toBe(Code.PermissionDenied)
    expect(
      await codeOf(other.getMediaFileStorage({ mediaFileId: randomUUID() })),
    ).toBe(Code.PermissionDenied)
  })
})
