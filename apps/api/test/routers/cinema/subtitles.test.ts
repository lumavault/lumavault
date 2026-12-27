import { randomUUID } from 'node:crypto'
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
import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createHouseholdFor } from '#/auth/server-helpers.js'
import { getSubtitleTrackById } from '#/data/cinema/subtitle/get-subtitle.js'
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
import { cinemaPendingReleases } from '#/db/schemas/cinema/quality.js'
import { iamHouseholds, iamObjectClaims } from '#/db/schemas/iam.js'
import {
  createStorageGateway,
  type StorageGateway,
  type StoredObject,
  type UploadObjectInput,
} from '#/lib/storage-gateway.js'
import type { TmdbClient } from '#/lib/tmdb/index.js'
import {
  DELETE_BATCH_MAX_IDS,
  SUBTITLE_MAX_BYTES,
  SUBTITLE_RELEASE_DELAY_MS,
} from '#/routers/cinema/constants.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { APP_NAMESPACE, reserveUpload } from '#/services/quotas/index.js'
import {
  createTestContext,
  signUp,
  TEST_ENV,
  type TestUser,
} from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import {
  ROOMY_DISK,
  startTestGateway,
  type TestGateway,
} from '#test/support/gateway.js'
import { captureLogs } from '#test/support/logs.js'
import { iamClient, TEST_MANIFEST_HASH } from '#test/support/rpc.js'
import { eq, inArray } from 'drizzle-orm'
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

const encoder = new TextEncoder()
const SAMPLE_VTT = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.500\nHello, world.\n'

interface FakeObject {
  stored: StoredObject
  data: Uint8Array
}

class FakeGateway implements StorageGateway {
  objects = new Map<string, FakeObject>()
  deleted: string[] = []

  commit(options: {
    app?: 'photos' | 'cinema' | 'arcade'
    filename?: string
    mimeType?: string
    data: Uint8Array
    sizeBytes?: bigint
  }): string {
    const id = randomUUID()
    const app = options.app ?? 'cinema'
    this.objects.set(id, {
      stored: {
        id,
        namespace: APP_NAMESPACE[app],
        sizeBytes: options.sizeBytes ?? BigInt(options.data.byteLength),
        sha256Digest: '0'.repeat(64),
        mimeType: options.mimeType ?? '',
        filename: options.filename ?? '',
        createdAt: new Date(),
      },
      data: options.data,
    })
    return id
  }

  async stat(objectId: string): Promise<StoredObject | null> {
    return this.objects.get(objectId)?.stored ?? null
  }

  async readHead(
    objectId: string,
    maxBytes: number,
  ): Promise<Uint8Array | null> {
    const entry = this.objects.get(objectId)
    if (!entry) {
      return null
    }
    return entry.data.subarray(0, maxBytes)
  }

  async upload(input: UploadObjectInput): Promise<StoredObject> {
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
    this.objects.set(id, { stored, data: input.bytes })
    return stored
  }

  async delete(objectId: string): Promise<void> {
    this.deleted.push(objectId)
    this.objects.delete(objectId)
  }

  async setThumbnail(): Promise<void> {}

  async listObjects(): Promise<never> {
    throw new Error('not used')
  }
  async runGarbageCollection(): Promise<number> {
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

function cinemaClient(
  app: Hono,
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

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
}

function mp4Bytes(): Uint8Array {
  const buf = new Uint8Array(24)
  new DataView(buf.buffer).setUint32(0, 24, false)
  buf.set(Buffer.from('ftyp', 'ascii'), 4)
  buf.set(Buffer.from('isom', 'ascii'), 8)
  buf.set(Buffer.from('mp41', 'ascii'), 16)
  return buf
}

let database: TestDatabase
let gateway: FakeGateway
let ctx: ModuleContext
let app: Hono
let superAdmin: TestUser
let otherSuperAdmin: TestUser
let viewer: TestUser
let nextTmdbId = 9000

const fakeTmdb: TmdbClient = {
  async search() {
    return []
  },
  async getMovie(tmdbId) {
    return {
      tmdbId,
      title: `Movie ${tmdbId}`,
      overview: 'Overview',
      releaseYear: 2024,
      releaseDate: '2024-03-31',
      runtimeMinutes: 120,
      posterPath: null,
      backdropPath: null,
      originalLanguage: null,
    }
  },
  async getSeries() {
    return null
  },
  async getSeason() {
    return null
  },
  async getMovieImdbId() {
    return null
  },
  async getSeriesImdbId() {
    return null
  },
  async getMovieOriginalLanguage() {
    return null
  },
  async getSeriesOriginalLanguage() {
    return null
  },
  async getMovieTitleDetails() {
    return null
  },
  async getSeriesTitleDetails() {
    return null
  },
}

async function addMp4(filename = 'Arrival.2016.mp4') {
  const data = mp4Bytes()
  const prepared = await iamClient(app, superAdmin.headers).prepareUpload({
    app: App.CINEMA,
    sizeBytes: BigInt(data.byteLength),
    sharedLibrary: true,
    manifestHash: TEST_MANIFEST_HASH,
  })
  const objectId = gateway.commit({ filename, mimeType: 'video/mp4', data })
  const res = await cinemaClient(app, superAdmin.headers).addMediaFile({
    reservationId: prepared.reservationId,
    objectId,
  })
  return { file: res.file!, reservationId: prepared.reservationId, objectId }
}

async function uploadSubtitle(options: {
  mediaFileId: string
  data?: Uint8Array
  sizeBytes?: bigint
  mimeType?: string
  language?: string
  label?: string
  isDefault?: boolean
  isForced?: boolean
  fromDownload?: boolean
  headers?: Headers
}) {
  const data = options.data ?? encoder.encode(SAMPLE_VTT)
  const sizeBytes = options.sizeBytes ?? BigInt(data.byteLength)
  const headers = options.headers ?? superAdmin.headers
  const prepared = await iamClient(app, headers).prepareUpload({
    app: App.CINEMA,
    sizeBytes,
    sharedLibrary: true,
    manifestHash: TEST_MANIFEST_HASH,
  })
  const objectId = gateway.commit({
    filename: 'track.vtt',
    mimeType: options.mimeType ?? 'text/vtt',
    data,
    sizeBytes,
  })
  return {
    reservationId: prepared.reservationId,
    objectId,
    call: () =>
      cinemaClient(app, headers).addSubtitleTrack({
        mediaFileId: options.mediaFileId,
        reservationId: prepared.reservationId,
        objectId,
        language: options.language ?? 'en',
        label: options.label ?? 'English',
        isDefault: options.isDefault ?? false,
        isForced: options.isForced ?? false,
        fromDownload: options.fromDownload ?? false,
      }),
  }
}

beforeAll(async () => {
  database = await createTestDatabase()
  gateway = new FakeGateway()
  ctx = createTestContext(database, { gateway, tmdb: fakeTmdb })
  app = createApp(ctx, await loadModules())

  superAdmin = await signUp(ctx, 'sub-admin@example.com')
  await database.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, superAdmin.id))

  otherSuperAdmin = await signUp(ctx, 'sub-admin2@example.com')
  await database.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, otherSuperAdmin.id))

  viewer = await signUp(ctx, 'sub-viewer@example.com')
  const household = await createHouseholdFor(ctx, viewer.id, 'Viewer Home')
  await database.db.insert(iamHouseholds).values({
    householdId: household.id,
    enabledApps: ['cinema'],
  })
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await database.db.delete(cinemaSubtitleTracks)
  await database.db.delete(cinemaMediaFiles)
  await database.db.delete(cinemaEpisodes)
  await database.db.delete(cinemaSeries)
  await database.db.delete(cinemaMovies)
  gateway.objects.clear()
  gateway.deleted = []
})

describe('subtitle permissions', () => {
  it('refuses unauthenticated callers and non-Super-Admin members', async () => {
    const { file } = await addMp4()
    const anon = cinemaClient(app)
    const member = cinemaClient(app, viewer.headers)

    for (const [client, expected] of [
      [anon, Code.Unauthenticated],
      [member, Code.PermissionDenied],
    ] as const) {
      expect(
        await codeOf(
          client.addSubtitleTrack({
            mediaFileId: file.id,
            reservationId: randomUUID(),
            objectId: 'obj-1',
            language: 'en',
          }),
        ),
      ).toBe(expected)
      expect(
        await codeOf(client.listSubtitleTracks({ mediaFileId: file.id })),
      ).toBe(expected)
      expect(
        await codeOf(
          client.deleteSubtitleTracks({ subtitleTrackIds: [randomUUID()] }),
        ),
      ).toBe(expected)
    }
  })

  it('rejects another admin reservation and household-scoped reservations', async () => {
    const { file } = await addMp4()
    const data = encoder.encode(SAMPLE_VTT)
    const otherRes = await iamClient(
      app,
      otherSuperAdmin.headers,
    ).prepareUpload({
      app: App.CINEMA,
      sizeBytes: BigInt(data.byteLength),
      sharedLibrary: true,
      manifestHash: TEST_MANIFEST_HASH,
    })
    const objId = gateway.commit({ data, mimeType: 'text/vtt' })
    expect(
      await codeOf(
        cinemaClient(app, superAdmin.headers).addSubtitleTrack({
          mediaFileId: file.id,
          reservationId: otherRes.reservationId,
          objectId: objId,
          language: 'en',
        }),
      ),
    ).toBe(Code.PermissionDenied)
    expect(gateway.objects.has(objId)).toBe(true)

    const household = await createHouseholdFor(
      ctx,
      superAdmin.id,
      'Admin Personal Home',
    )
    await database.db.insert(iamHouseholds).values({
      householdId: household.id,
      enabledApps: ['cinema'],
      storageCapBytes: 1024n * 1024n,
    })

    // PrepareUpload refuses household uploads, so reserve directly to prove the finish does too.
    const hhRes = await reserveUpload(ctx, {
      userId: superAdmin.id,
      app: 'cinema',
      sizeBytes: BigInt(data.byteLength),
      billing: { kind: 'household', householdId: household.id },
    })
    expect(
      await codeOf(
        cinemaClient(app, superAdmin.headers).addSubtitleTrack({
          mediaFileId: file.id,
          reservationId: hhRes.reservationId,
          objectId: objId,
          language: 'en',
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(objId)).toBe(true)
  })
})

describe('AddSubtitleTrack, ListSubtitleTracks, and DeleteSubtitleTracks', () => {
  it('adds tracks with normalized languages, allows empty labels, and stays idempotent on retry', async () => {
    const { file } = await addMp4()
    const admin = cinemaClient(app, superAdmin.headers)

    const first = await uploadSubtitle({
      mediaFileId: file.id,
      language: 'eng',
      label: '',
      isDefault: true,
      isForced: false,
      mimeType: 'text/vtt; charset=utf-8',
    })
    const added = await first.call()
    expect(added.track).toMatchObject({
      language: 'en',
      label: '',
      isDefault: true,
      isForced: false,
    })
    expect(added.track?.url).toContain(`/v1/stream/${first.objectId}?token=`)
    expect(timestampDate(added.track!.expiresAt!).getTime()).toBeGreaterThan(
      Date.now(),
    )

    // Idempotent retry for the same media file returns the same track without duplicating.
    const retried = await first.call()
    expect(retried.track?.id).toBe(added.track?.id)

    const french = await uploadSubtitle({
      mediaFileId: file.id,
      language: 'fre',
      label: 'French (Forced)',
      isDefault: false,
      isForced: true,
    })
    await french.call()

    const unknown = await uploadSubtitle({
      mediaFileId: file.id,
      language: 'und',
      label: 'Unknown',
    })
    const addedUnknown = await unknown.call()
    expect(addedUnknown.track?.language).toBe('')

    const listed = await cinemaClient(app, superAdmin.headers, {
      useHttpGet: true,
    }).listSubtitleTracks({ mediaFileId: file.id })
    expect(
      listed.tracks.map((t) => [t.language, t.label, t.isDefault, t.isForced]),
    ).toEqual([
      ['en', '', true, false],
      ['', 'Unknown', false, false],
      ['fr', 'French (Forced)', false, true],
    ])

    expect(
      await codeOf(admin.listSubtitleTracks({ mediaFileId: randomUUID() })),
    ).toBe(Code.NotFound)
  })

  it('marks tracks the downloader extracted, and every other track as added by hand', async () => {
    const { file } = await addMp4()
    const extracted = await (
      await uploadSubtitle({ mediaFileId: file.id, fromDownload: true })
    ).call()
    const byHand = await (
      await uploadSubtitle({ mediaFileId: file.id, language: 'fr' })
    ).call()

    const rows = await database.db
      .select()
      .from(cinemaSubtitleTracks)
      .where(eq(cinemaSubtitleTracks.mediaFileId, file.id))
    const sources = new Map(rows.map((row) => [row.id, row.source]))
    expect(sources.get(extracted.track!.id)).toBe('download')
    expect(sources.get(byHand.track!.id)).toBe('manual')
  })

  it('prevents cross-table and cross-file object reuse without deleting live objects', async () => {
    const firstFile = await addMp4('first.mp4')
    const secondFile = await addMp4('second.mp4')
    const admin = cinemaClient(app, superAdmin.headers)

    // Reusing a live media file object in AddSubtitleTrack must fail without releasing the video.
    expect(
      await codeOf(
        admin.addSubtitleTrack({
          mediaFileId: firstFile.file.id,
          reservationId: firstFile.reservationId,
          objectId: firstFile.objectId,
          language: 'en',
        }),
      ),
    ).toBe(Code.AlreadyExists)
    expect(gateway.objects.has(firstFile.objectId)).toBe(true)

    const sub = await uploadSubtitle({ mediaFileId: firstFile.file.id })
    await sub.call()

    // Reusing a live subtitle object in AddMediaFile must fail without releasing the subtitle.
    expect(
      await codeOf(
        admin.addMediaFile({
          reservationId: sub.reservationId,
          objectId: sub.objectId,
        }),
      ),
    ).toBe(Code.AlreadyExists)
    expect(gateway.objects.has(sub.objectId)).toBe(true)

    // Reusing a subtitle object on a different media file must fail without releasing it.
    expect(
      await codeOf(
        admin.addSubtitleTrack({
          mediaFileId: secondFile.file.id,
          reservationId: sub.reservationId,
          objectId: sub.objectId,
          language: 'en',
        }),
      ),
    ).toBe(Code.AlreadyExists)
    expect(gateway.objects.has(sub.objectId)).toBe(true)
  })

  it('rejects bad MIME types, non-WebVTT bytes, oversized files, bad languages, and missing media files while releasing objects', async () => {
    const { file } = await addMp4()

    const badMime = await uploadSubtitle({
      mediaFileId: file.id,
      mimeType: 'text/html',
    })
    expect(await codeOf(badMime.call())).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(badMime.objectId)).toBe(false)

    const emptyMime = await uploadSubtitle({
      mediaFileId: file.id,
      mimeType: '',
    })
    expect(await codeOf(emptyMime.call())).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(emptyMime.objectId)).toBe(false)

    const badBody = await uploadSubtitle({
      mediaFileId: file.id,
      data: encoder.encode('1\n00:00:01,000 --> 00:00:02,000\nNot VTT\n'),
    })
    expect(await codeOf(badBody.call())).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(badBody.objectId)).toBe(false)

    const tooLarge = await uploadSubtitle({
      mediaFileId: file.id,
      sizeBytes: BigInt(SUBTITLE_MAX_BYTES + 1),
    })
    expect(await codeOf(tooLarge.call())).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(tooLarge.objectId)).toBe(false)

    const badLang = await uploadSubtitle({
      mediaFileId: file.id,
      language: 'zzz',
    })
    expect(await codeOf(badLang.call())).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(badLang.objectId)).toBe(false)

    const missingFile = await uploadSubtitle({ mediaFileId: randomUUID() })
    expect(await codeOf(missingFile.call())).toBe(Code.NotFound)
    expect(gateway.objects.has(missingFile.objectId)).toBe(false)
  })

  it('deletes a subtitle track idempotently and holds its object for open players', async () => {
    const { file } = await addMp4()
    const sub = await uploadSubtitle({ mediaFileId: file.id })
    const added = await sub.call()
    const trackId = added.track!.id
    const admin = cinemaClient(app, superAdmin.headers)

    const before = Date.now()
    await admin.deleteSubtitleTracks({ subtitleTrackIds: [trackId] })
    expect(await getSubtitleTrackById(database.db, trackId)).toBeNull()
    expect(
      (await admin.listSubtitleTracks({ mediaFileId: file.id })).tracks,
    ).toEqual([])
    // An open master still links the object, so it stays until the release sweep.
    expect(gateway.objects.has(sub.objectId)).toBe(true)
    const [pending] = await database.db
      .select()
      .from(cinemaPendingReleases)
      .where(eq(cinemaPendingReleases.objectId, sub.objectId))
    expect(pending!.releaseAt.getTime()).toBeGreaterThanOrEqual(
      before + SUBTITLE_RELEASE_DELAY_MS,
    )
    expect(pending!.releaseAt.getTime()).toBeLessThanOrEqual(
      Date.now() + SUBTITLE_RELEASE_DELAY_MS,
    )

    // Deleting an already-deleted or unknown track succeeds.
    await expect(
      admin.deleteSubtitleTracks({ subtitleTrackIds: [trackId] }),
    ).resolves.toEqual(expect.objectContaining({}))
    await expect(
      admin.deleteSubtitleTracks({ subtitleTrackIds: [randomUUID()] }),
    ).resolves.toEqual(expect.objectContaining({}))
  })

  it('deletes several subtitle tracks in one call and rejects a bad list without deleting', async () => {
    const { file } = await addMp4()
    const subs = [
      await uploadSubtitle({ mediaFileId: file.id, language: 'en' }),
      await uploadSubtitle({ mediaFileId: file.id, language: 'es' }),
      await uploadSubtitle({ mediaFileId: file.id, language: 'fr' }),
    ]
    const trackIds: string[] = []
    for (const sub of subs) {
      trackIds.push((await sub.call()).track!.id)
    }
    const admin = cinemaClient(app, superAdmin.headers)

    expect(
      await codeOf(
        admin.deleteSubtitleTracks({
          subtitleTrackIds: [trackIds[0]!, 'not-a-uuid'],
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(admin.deleteSubtitleTracks({ subtitleTrackIds: [] })),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        admin.deleteSubtitleTracks({
          subtitleTrackIds: Array.from(
            { length: DELETE_BATCH_MAX_IDS + 1 },
            () => randomUUID(),
          ),
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(
      (await admin.listSubtitleTracks({ mediaFileId: file.id })).tracks,
    ).toHaveLength(3)

    // An unknown ID in the list is skipped, and a repeated one is deleted once.
    await admin.deleteSubtitleTracks({
      subtitleTrackIds: [
        trackIds[0]!,
        trackIds[1]!,
        trackIds[0]!,
        randomUUID(),
      ],
    })

    const left = await admin.listSubtitleTracks({ mediaFileId: file.id })
    expect(left.tracks.map((track) => track.id)).toEqual([trackIds[2]])
    const pending = await database.db
      .select()
      .from(cinemaPendingReleases)
      .where(
        inArray(
          cinemaPendingReleases.objectId,
          subs.map((sub) => sub.objectId),
        ),
      )
    expect(pending.map((row) => row.objectId).sort()).toEqual(
      [subs[0]!.objectId, subs[1]!.objectId].sort(),
    )
  })
})

describe('cleanup on media file delete and replacement', () => {
  it('releases all attached subtitle objects when DeleteMediaFiles runs', async () => {
    const { file } = await addMp4('delete-with-subs.mp4')
    const sub1 = await uploadSubtitle({ mediaFileId: file.id, language: 'en' })
    const sub2 = await uploadSubtitle({ mediaFileId: file.id, language: 'es' })
    await sub1.call()
    await sub2.call()

    await cinemaClient(app, superAdmin.headers).deleteMediaFiles({
      mediaFileIds: [file.id],
    })

    expect(gateway.objects.has(file.objectId)).toBe(false)
    expect(gateway.objects.has(sub1.objectId)).toBe(false)
    expect(gateway.objects.has(sub2.objectId)).toBe(false)
    const remainingTracks = await database.db
      .select()
      .from(cinemaSubtitleTracks)
    expect(remainingTracks).toEqual([])
  })

  it('releases old subtitle objects best-effort when MatchMediaFile replaces an existing file', async () => {
    const admin = cinemaClient(app, superAdmin.headers)
    const tmdbMovieId = ++nextTmdbId
    const first = await addMp4('old-copy.mp4')
    const oldSub1 = await uploadSubtitle({
      mediaFileId: first.file.id,
      language: 'en',
    })
    const oldSub2 = await uploadSubtitle({
      mediaFileId: first.file.id,
      language: 'fr',
    })
    await oldSub1.call()
    await oldSub2.call()

    await admin.matchMediaFile({
      mediaFileId: first.file.id,
      target: { case: 'tmdbMovieId', value: tmdbMovieId },
    })

    const second = await addMp4('new-copy.mp4')
    const newSub = await uploadSubtitle({
      mediaFileId: second.file.id,
      language: 'de',
    })
    await newSub.call()

    // Even if releasing the first replaced subtitle throws, the rest still get released.
    const origDelete = gateway.delete.bind(gateway)
    const spy = vi.spyOn(gateway, 'delete').mockImplementation(async (id) => {
      if (id === oldSub1.objectId) {
        throw new ConnectError('transient error', Code.Unavailable)
      }
      return origDelete(id)
    })
    const logs = captureLogs()
    try {
      const replaced = await admin.matchMediaFile({
        mediaFileId: second.file.id,
        target: { case: 'tmdbMovieId', value: tmdbMovieId },
      })
      expect(replaced.replacedExisting).toBe(true)
    } finally {
      spy.mockRestore()
      logs.restore()
    }

    expect(gateway.objects.has(first.objectId)).toBe(false)
    expect(gateway.objects.has(oldSub2.objectId)).toBe(false)
    expect(gateway.objects.has(second.objectId)).toBe(true)
    expect(gateway.objects.has(newSub.objectId)).toBe(true)

    const [oldClaim1] = await database.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, oldSub1.objectId))
    expect(oldClaim1?.releasedAt).toBeInstanceOf(Date)

    const listed = await admin.listSubtitleTracks({
      mediaFileId: second.file.id,
    })
    expect(listed.tracks.map((t) => t.language)).toEqual(['de'])
  })
})

describe('GetPlayback with subtitles against a running Gateway', () => {
  let realGw: TestGateway
  let realApp: Hono

  beforeAll(async () => {
    realGw = await startTestGateway()
    const realCtx = createTestContext(database, {
      env: { LUMAVAULT_GATEWAY_URL: realGw.baseUrl },
      gateway: createStorageGateway({
        baseUrl: realGw.baseUrl,
        serviceKey: TEST_ENV.LUMAVAULT_SERVICE_KEY,
      }),
      tmdb: fakeTmdb,
    })
    realApp = createApp(realCtx, await loadModules())
  })

  afterAll(async () => {
    await realGw?.stop()
  })

  it('serves added WebVTT tracks via GetPlayback with working text/vtt Gateway links', async () => {
    const sdk = new LumaVaultClient({ baseUrl: realGw.baseUrl })
    const adminIam = iamClient(realApp, superAdmin.headers)
    const adminCinema = cinemaClient(realApp, superAdmin.headers)

    // Upload an MP4 and match it to a movie.
    const videoData = mp4Bytes()
    const videoUpload = await sdk.prepareUpload(videoData)
    const videoPrep = await adminIam.prepareUpload({
      app: App.CINEMA,
      sizeBytes: BigInt(videoData.byteLength),
      sharedLibrary: true,
      manifestHash: videoUpload.manifestHash,
    })
    const videoObj = await sdk.upload(videoUpload, {
      namespace: Namespace.CINEMA,
      ticket: videoPrep.uploadTicket,
      filename: 'Arrival.mp4',
      mimeType: 'video/mp4',
    })
    const addedVideo = await adminCinema.addMediaFile({
      reservationId: videoPrep.reservationId,
      objectId: videoObj.id,
    })
    const matched = await adminCinema.matchMediaFile({
      mediaFileId: addedVideo.file!.id,
      target: { case: 'tmdbMovieId', value: ++nextTmdbId },
    })
    const movieId =
      matched.file!.match.case === 'movie'
        ? matched.file!.match.value.movieId
        : ''
    // GetPlayback plays only HLS, so the file also needs a video variant and its own audio.
    const [videoVariantId, audioId] = [`obj-${randomUUID()}`, `obj-${randomUUID()}`]
    await database.db.insert(iamObjectClaims).values([
      { objectId: videoVariantId, app: 'cinema', bytes: 1024n },
      { objectId: audioId, app: 'cinema', bytes: 1024n },
    ])
    await database.db.insert(cinemaVideoVariants).values({
      mediaFileId: addedVideo.file!.id,
      objectId: videoVariantId,
    })
    await database.db.insert(cinemaAudioTracks).values({
      mediaFileId: addedVideo.file!.id,
      streamIndex: 1,
      codec: 'aac',
      channels: 2,
      isDefault: true,
      objectId: audioId,
    })

    // Upload a WebVTT subtitle track to the media file.
    const vttData = encoder.encode(SAMPLE_VTT)
    const subUpload = await sdk.prepareUpload(vttData)
    const subPrep = await adminIam.prepareUpload({
      app: App.CINEMA,
      sizeBytes: BigInt(vttData.byteLength),
      sharedLibrary: true,
      manifestHash: subUpload.manifestHash,
    })
    const subObj = await sdk.upload(subUpload, {
      namespace: Namespace.CINEMA,
      ticket: subPrep.uploadTicket,
      filename: 'Arrival.en.vtt',
      mimeType: 'text/vtt',
    })
    await adminCinema.addSubtitleTrack({
      mediaFileId: addedVideo.file!.id,
      reservationId: subPrep.reservationId,
      objectId: subObj.id,
      language: 'eng',
      label: 'English',
      isDefault: true,
      isForced: false,
    })

    // Regular viewer calls GetPlayback and fetches the returned subtitle link directly from Gateway.
    const playback = await cinemaClient(realApp, viewer.headers, {
      useHttpGet: true,
    }).getPlayback({
      target: { target: { case: 'movieId', value: movieId } },
    })
    expect(playback.subtitles).toHaveLength(1)
    expect(playback.subtitles[0]).toMatchObject({
      language: 'en',
      label: 'English',
      isDefault: true,
      isForced: false,
    })

    const res = await fetch(playback.subtitles[0]!.url)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/vtt')
    expect(await res.text()).toBe(SAMPLE_VTT)
  })
})
