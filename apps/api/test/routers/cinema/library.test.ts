import { randomUUID } from 'node:crypto'
import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { LumaVaultClient, Namespace } from '@lumavault/sdk'
import {
  CinemaService,
  MediaContainer,
  MediaFileFilter,
  MediaFileKind,
  UnsupportedMediaFormatErrorSchema,
  type ContinueWatchingItem,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createHouseholdFor } from '#/auth/server-helpers.js'
import { listAudioTracksByMediaFileId } from '#/data/cinema/audio/get-audio-tracks.js'
import { deleteMediaFile } from '#/data/cinema/media-file/delete-media-file.js'
import { getMediaFileById } from '#/data/cinema/media-file/get-media-file.js'
import { getActiveObjectClaim } from '#/data/iam/object-claim/get-object-claim.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaAudioTracks,
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { iamHouseholds, iamObjectClaims } from '#/db/schemas/iam.js'
import { MAX_PAGE_SIZE } from '#/lib/constants.js'
import {
  createStorageGateway,
  type StorageGateway,
  type StoredObject,
  type UploadObjectInput,
} from '#/lib/storage-gateway.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import {
  APP_NAMESPACE,
  reserveUpload,
  signObjectReadTicket,
  storeServerObject,
} from '#/services/quotas/index.js'
import {
  continueWatchingOf,
  recentlyAddedOf,
} from '#test/support/cinema-home.js'
import {
  createTestContext,
  signUp,
  TEST_ENV,
  type TestUser,
} from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import {
  ROOMY_DISK,
  startTestGateway,
  type TestGateway,
} from '#test/support/gateway.js'
import { captureLogs } from '#test/support/logs.js'
import { iamClient, TEST_MANIFEST_HASH } from '#test/support/rpc.js'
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

function cwMovie(entry: ContinueWatchingItem | undefined) {
  return entry?.item.case === 'movie' ? entry.item.value : undefined
}

function ftypBytes(
  majorBrand: string,
  compatibleBrands: string[] = [],
  minorVersion = 0,
): Uint8Array {
  const size = 16 + compatibleBrands.length * 4
  const buf = new Uint8Array(size)
  const view = new DataView(buf.buffer)
  view.setUint32(0, size, false)
  buf.set(Buffer.from('ftyp', 'ascii'), 4)
  buf.set(Buffer.from(majorBrand, 'ascii'), 8)
  view.setUint32(12, minorVersion, false)
  compatibleBrands.forEach((brand, index) => {
    buf.set(Buffer.from(brand, 'ascii'), 16 + index * 4)
  })
  return buf
}

function ebmlBytes(docType: string): Uint8Array {
  const docTypeBytes = Buffer.from(docType, 'ascii')
  return Uint8Array.from([
    0x1a,
    0x45,
    0xdf,
    0xa3,
    0x9f,
    0x42,
    0x82,
    0x80 | docTypeBytes.length,
    ...docTypeBytes,
  ])
}

function aviBytes(): Uint8Array {
  const buf = new Uint8Array(16)
  buf.set(Buffer.from('RIFF', 'ascii'), 0)
  buf.set(Buffer.from('AVI ', 'ascii'), 8)
  return buf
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

let database: TestDatabase
let gateway: FakeGateway
let ctx: ModuleContext
let app: Hono
let superAdmin: TestUser
let otherSuperAdmin: TestUser
let householdOwner: TestUser
let householdMember: TestUser
let householdId: string

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  gateway = new FakeGateway()
  ctx = createTestContext(database, { gateway })
  app = createApp(ctx, await loadModules())

  superAdmin = await signUp(ctx, 'super@example.com')
  otherSuperAdmin = await signUp(ctx, 'super2@example.com')
  householdOwner = await signUp(ctx, 'owner@example.com')
  householdMember = await signUp(ctx, 'member@example.com')

  await database.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, superAdmin.id))
  await database.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, otherSuperAdmin.id))

  householdId = (await createHouseholdFor(ctx, householdOwner.id, 'Home')).id
  await database.db.insert(iamHouseholds).values({
    householdId,
    storageCapBytes: 10_000n,
    enabledApps: ['cinema', 'photos'],
  })
  await ctx.auth.api.addMember({
    body: {
      userId: householdMember.id,
      organizationId: householdId,
      role: 'member',
    },
  })
  await ctx.auth.api.addMember({
    body: {
      userId: superAdmin.id,
      organizationId: householdId,
      role: 'member',
    },
  })
})

beforeEach(async () => {
  await database.db.delete(cinemaWatchProgress)
  await database.db.delete(cinemaMediaFiles)
  await database.db.delete(cinemaEpisodes)
  await database.db.delete(cinemaSeries)
  await database.db.delete(cinemaMovies)
  gateway.objects.clear()
  gateway.deleted = []
})

afterAll(async () => {
  await database?.drop()
})

async function prepareSharedCinemaUpload(
  caller: TestUser,
  data: Uint8Array,
  options: {
    filename?: string
    mimeType?: string
    sizeBytes?: bigint
    reserveBytes?: bigint
  } = {},
) {
  const actualSize = options.sizeBytes ?? BigInt(data.byteLength)
  const reserveSize =
    options.reserveBytes ?? (actualSize > 0n ? actualSize : 64n)
  const { reservationId } = await iamClient(app, caller.headers).prepareUpload({
    app: App.CINEMA,
    sizeBytes: reserveSize,
    sharedLibrary: true,
    manifestHash: TEST_MANIFEST_HASH,
  })
  const objectId = gateway.commit({
    app: 'cinema',
    filename: options.filename ?? 'movie.mp4',
    mimeType: options.mimeType,
    data,
    sizeBytes: actualSize,
  })
  return { reservationId, objectId }
}

describe('Super-Admin access', () => {
  const calls: [
    string,
    (client: Client<typeof CinemaService>) => Promise<unknown>,
  ][] = [
    [
      'AddMediaFile',
      (c) => c.addMediaFile({ reservationId: randomUUID(), objectId: 'obj-1' }),
    ],
    ['ListMediaFiles', (c) => c.listMediaFiles({})],
    [
      'GetMediaFileStream',
      (c) => c.getMediaFileStream({ mediaFileId: randomUUID() }),
    ],
    [
      'UpdateMediaFileAudio',
      (c) => c.updateMediaFileAudio({ mediaFileId: randomUUID() }),
    ],
    [
      'DeleteMediaFile',
      (c) => c.deleteMediaFile({ mediaFileId: randomUUID() }),
    ],
  ]

  it.each(calls)('%s rejects unauthenticated callers', async (_name, call) => {
    expect(await codeOf(call(cinemaClient(app)))).toBe(Code.Unauthenticated)
  })

  it.each(calls)(
    '%s refuses a non-Super-Admin household Member',
    async (_name, call) => {
      expect(
        await codeOf(call(cinemaClient(app, householdMember.headers))),
      ).toBe(Code.PermissionDenied)
    },
  )

  it.each(calls)(
    '%s refuses a non-Super-Admin household Owner',
    async (_name, call) => {
      expect(
        await codeOf(call(cinemaClient(app, householdOwner.headers))),
      ).toBe(Code.PermissionDenied)
    },
  )
})

describe('AddMediaFile', () => {
  it('adds MP4 and QuickTime MOV files and lists them with filename, container, and size', async () => {
    const mp4Upload = await prepareSharedCinemaUpload(
      superAdmin,
      ftypBytes('isom', ['isom', 'iso2', 'avc1', 'mp41'], 512),
      { filename: 'Dune.Part.Two.2024.mp4', sizeBytes: 4_200_000_000n },
    )
    const movUpload = await prepareSharedCinemaUpload(
      superAdmin,
      ftypBytes('qt  ', ['qt  ']),
      { filename: 'Home.Movie.mov', sizeBytes: 980_000_000n },
    )

    const client = cinemaClient(app, superAdmin.headers)
    const mp4Res = await client.addMediaFile(mp4Upload)
    const movRes = await client.addMediaFile(movUpload)

    expect(mp4Res.file).toMatchObject({
      objectId: mp4Upload.objectId,
      filename: 'Dune.Part.Two.2024.mp4',
      sizeBytes: 4_200_000_000n,
      kind: MediaFileKind.ORIGINAL,
      container: MediaContainer.MP4,
      match: { case: undefined },
    })
    expect(mp4Res.file!.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(mp4Res.file!.addedAt).toBeDefined()

    expect(movRes.file).toMatchObject({
      objectId: movUpload.objectId,
      filename: 'Home.Movie.mov',
      sizeBytes: 980_000_000n,
      kind: MediaFileKind.ORIGINAL,
      container: MediaContainer.MOV,
      match: { case: undefined },
    })

    const listed = await client.listMediaFiles({})
    expect(listed.files.map((f) => f.id)).toEqual([
      mp4Res.file!.id,
      movRes.file!.id,
    ])
    expect(listed.files.map((f) => f.container)).toEqual([
      MediaContainer.MP4,
      MediaContainer.MOV,
    ])
    expect(listed.files.map((f) => f.sizeBytes)).toEqual([
      4_200_000_000n,
      980_000_000n,
    ])

    const byId = await getMediaFileById(database.db, mp4Res.file!.id)
    expect(byId?.file.filename).toBe('Dune.Part.Two.2024.mp4')
    expect(await getMediaFileById(database.db, 'not-a-uuid')).toBeNull()
  })

  it('recognizes MP4 files with a vendor major brand and mp42 compatible brand', async () => {
    const upload = await prepareSharedCinemaUpload(
      superAdmin,
      ftypBytes('XAVC', ['XAVC', 'mp42', 'iso2']),
      { filename: 'camera.mp4', sizeBytes: 512n },
    )
    const res = await cinemaClient(app, superAdmin.headers).addMediaFile(upload)
    expect(res.file?.container).toBe(MediaContainer.MP4)
  })

  it('is idempotent when called again with the same reservation and object', async () => {
    const upload = await prepareSharedCinemaUpload(
      superAdmin,
      ftypBytes('mp42', ['mp42', 'isom']),
      { filename: 'retry.mp4', sizeBytes: 128n },
    )
    const client = cinemaClient(app, superAdmin.headers)
    const first = await client.addMediaFile(upload)
    const second = await client.addMediaFile(upload)
    expect(second.file).toEqual(first.file)
  })

  it('rejects an MKV renamed to .mp4 with UnsupportedMediaFormatError and deletes it from the Gateway', async () => {
    const upload = await prepareSharedCinemaUpload(
      superAdmin,
      ebmlBytes('matroska'),
      { filename: 'Inception.2010.mp4', sizeBytes: 1024n },
    )
    const err = await catchConnectError(
      cinemaClient(app, superAdmin.headers).addMediaFile(upload),
    )

    expect(err).not.toBeNull()
    expect(err!.code).toBe(Code.InvalidArgument)
    const [detail] = err!.findDetails(UnsupportedMediaFormatErrorSchema)
    expect(detail).toMatchObject({
      detectedFormat: 'video/x-matroska',
      supportedContainers: [MediaContainer.MP4, MediaContainer.MOV],
    })

    expect(gateway.deleted).toContain(upload.objectId)
    expect(gateway.objects.has(upload.objectId)).toBe(false)

    const [claim] = await database.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, upload.objectId))
    expect(claim?.releasedAt).not.toBeNull()

    const rows = await database.db.select().from(cinemaMediaFiles)
    expect(rows).toHaveLength(0)
  })

  it.each([
    ['WebM', ebmlBytes('webm'), 'video/webm'],
    ['AVI', aviBytes(), 'video/x-msvideo'],
    ['HEIC image', ftypBytes('heic', ['mif1', 'heic']), 'image/heic'],
    [
      'random bytes',
      Uint8Array.from([0xde, 0xad, 0xbe, 0xef, 1, 2, 3, 4, 5, 6, 7, 8]),
      '',
    ],
    ['empty file', new Uint8Array(0), ''],
  ])(
    'rejects %s renamed to .mp4 and releases the object',
    async (_label, bytes, expectedFormat) => {
      const upload = await prepareSharedCinemaUpload(superAdmin, bytes, {
        filename: 'fake.mp4',
        sizeBytes: BigInt(bytes.byteLength),
        reserveBytes: 256n,
      })
      const err = await catchConnectError(
        cinemaClient(app, superAdmin.headers).addMediaFile(upload),
      )

      expect(err?.code).toBe(Code.InvalidArgument)
      const [detail] = err!.findDetails(UnsupportedMediaFormatErrorSchema)
      expect(detail).toMatchObject({
        detectedFormat: expectedFormat,
        supportedContainers: [MediaContainer.MP4, MediaContainer.MOV],
      })
      expect(gateway.objects.has(upload.objectId)).toBe(false)
    },
  )

  it('rejects bad IDs, wrong reservations, and non-shared-library uploads', async () => {
    const client = cinemaClient(app, superAdmin.headers)
    const mp4 = ftypBytes('isom', ['isom'])

    expect(
      await codeOf(client.addMediaFile({ reservationId: '', objectId: 'obj' })),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        client.addMediaFile({ reservationId: 'not-a-uuid', objectId: 'obj' }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        client.addMediaFile({ reservationId: randomUUID(), objectId: '' }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        client.addMediaFile({
          reservationId: randomUUID(),
          objectId: '../escape',
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        client.addMediaFile({
          reservationId: randomUUID(),
          objectId: randomUUID(),
        }),
      ),
    ).toBe(Code.NotFound)

    // Reservation belonging to a different Super-Admin.
    const otherUpload = await prepareSharedCinemaUpload(otherSuperAdmin, mp4)
    expect(await codeOf(client.addMediaFile(otherUpload))).toBe(
      Code.PermissionDenied,
    )

    // Household-billed Cinema reservation is refused without modifying household bytes.
    // PrepareUpload refuses both, so reserve directly to prove the finish refuses them too.
    const householdRes = await reserveUpload(ctx, {
      userId: superAdmin.id,
      app: 'cinema',
      sizeBytes: 100n,
      billing: { kind: 'household', householdId },
    })
    const householdObj = gateway.commit({
      app: 'cinema',
      filename: 'hh.mp4',
      data: mp4,
      sizeBytes: 100n,
    })
    expect(
      await codeOf(
        client.addMediaFile({
          reservationId: householdRes.reservationId,
          objectId: householdObj,
        }),
      ),
    ).toBe(Code.InvalidArgument)
    const [hh] = await database.db
      .select()
      .from(iamHouseholds)
      .where(eq(iamHouseholds.householdId, householdId))
    expect(hh?.usedBytes).toBe(0n)

    // Shared-library Arcade reservation is refused by CinemaService.
    const arcadeRes = await reserveUpload(ctx, {
      userId: superAdmin.id,
      app: 'arcade',
      sizeBytes: 100n,
      billing: { kind: 'shared' },
    })
    const arcadeObj = gateway.commit({
      app: 'arcade',
      filename: 'rom.gba',
      data: mp4,
      sizeBytes: 100n,
    })
    expect(
      await codeOf(
        client.addMediaFile({
          reservationId: arcadeRes.reservationId,
          objectId: arcadeObj,
        }),
      ),
    ).toBe(Code.InvalidArgument)

    // Missing Gateway object fails with NotFound.
    const missingRes = await iamClient(app, superAdmin.headers).prepareUpload({
      app: App.CINEMA,
      sizeBytes: 100n,
      sharedLibrary: true,
      manifestHash: TEST_MANIFEST_HASH,
    })
    expect(
      await codeOf(
        client.addMediaFile({
          reservationId: missingRes.reservationId,
          objectId: randomUUID(),
        }),
      ),
    ).toBe(Code.NotFound)

    // Reusing an already-claimed object with a new reservation fails with AlreadyExists.
    const claimed = await prepareSharedCinemaUpload(superAdmin, mp4)
    await client.addMediaFile(claimed)
    const secondRes = await iamClient(app, superAdmin.headers).prepareUpload({
      app: App.CINEMA,
      sizeBytes: 100n,
      sharedLibrary: true,
      manifestHash: TEST_MANIFEST_HASH,
    })
    expect(
      await codeOf(
        client.addMediaFile({
          reservationId: secondRes.reservationId,
          objectId: claimed.objectId,
        }),
      ),
    ).toBe(Code.AlreadyExists)
  })

  it('stores normalized audio tracks and optional claimed rendition objects', async () => {
    const upload = await prepareSharedCinemaUpload(
      superAdmin,
      ftypBytes('isom', ['isom', 'iso2', 'avc1', 'mp41'], 512),
      { filename: 'multi-audio.mp4', sizeBytes: 2_000n },
    )
    const renditionBytes = ftypBytes('isom', ['isom'])
    const rendition = await prepareSharedCinemaUpload(
      superAdmin,
      renditionBytes,
      { filename: 'track-fre.m4a' },
    )

    const client = cinemaClient(app, superAdmin.headers)
    const res = await client.addMediaFile({
      ...upload,
      audioTracks: [
        {
          streamIndex: 2,
          language: 'fre',
          label: ' French 5.1 ',
          codec: ' ac3 ',
          channels: 6,
          isDefault: false,
          reservationId: rendition.reservationId,
          objectId: rendition.objectId,
        },
        {
          streamIndex: 0,
          language: 'eng',
          label: 'English',
          codec: 'aac',
          channels: 2,
          isDefault: true,
        },
        {
          streamIndex: 3,
          language: 'und',
          label: 'Commentary',
          codec: 'aac',
          channels: 2,
          isDefault: false,
        },
        {
          streamIndex: 4,
          language: 'pt-br',
          label: 'Portuguese',
          codec: 'aac',
          channels: 2,
          isDefault: false,
        },
      ],
    })

    // The size adds up the video and the rendition, the same as the library list reports.
    const size = 2_000n + BigInt(renditionBytes.byteLength)
    expect(res.file!.sizeBytes).toBe(size)
    const listed = await client.listMediaFiles({})
    expect(listed.files.find((f) => f.id === res.file!.id)?.sizeBytes).toBe(
      size,
    )

    const tracks = await listAudioTracksByMediaFileId(database.db, res.file!.id)
    expect(tracks).toHaveLength(4)
    expect(
      tracks.map((t) => ({
        streamIndex: t.streamIndex,
        language: t.language,
        label: t.label,
        codec: t.codec,
        channels: t.channels,
        isDefault: t.isDefault,
        objectId: t.objectId,
      })),
    ).toEqual([
      {
        streamIndex: 0,
        language: 'en',
        label: 'English',
        codec: 'aac',
        channels: 2,
        isDefault: true,
        objectId: null,
      },
      {
        streamIndex: 2,
        language: 'fr',
        label: 'French 5.1',
        codec: 'ac3',
        channels: 6,
        isDefault: false,
        objectId: rendition.objectId,
      },
      {
        streamIndex: 3,
        language: null,
        label: 'Commentary',
        codec: 'aac',
        channels: 2,
        isDefault: false,
        objectId: null,
      },
      {
        streamIndex: 4,
        language: 'pt-BR',
        label: 'Portuguese',
        codec: 'aac',
        channels: 2,
        isDefault: false,
        objectId: null,
      },
    ])
  })

  it('rejects malformed language, duplicate streamIndex, and non-positive channels after releasing uploaded objects', async () => {
    const client = cinemaClient(app, superAdmin.headers)
    const mp4 = ftypBytes('isom', ['isom', 'mp41'], 512)

    // Malformed language code releases main object and any audio rendition object.
    const badLangUpload = await prepareSharedCinemaUpload(superAdmin, mp4, {
      filename: 'bad-lang.mp4',
    })
    const rendition = await prepareSharedCinemaUpload(
      superAdmin,
      ftypBytes('isom', ['isom']),
      { filename: 'rendition.m4a' },
    )
    expect(
      await codeOf(
        client.addMediaFile({
          ...badLangUpload,
          audioTracks: [
            {
              streamIndex: 0,
              language: 'not_a_tag!',
              channels: 2,
              reservationId: rendition.reservationId,
              objectId: rendition.objectId,
            },
          ],
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(badLangUpload.objectId)).toBe(false)
    expect(gateway.objects.has(rendition.objectId)).toBe(false)

    // An unrelated Cinema object passed without a reservation is rejected and left alone.
    const artUpload = await prepareSharedCinemaUpload(superAdmin, mp4, {
      filename: 'art-adopt.mp4',
    })
    const art = await storeServerObject(
      { db: database.db, gateway },
      {
        app: 'cinema',
        filename: 'poster.jpg',
        mimeType: 'image/jpeg',
        bytes: new Uint8Array([1, 2, 3]),
      },
    )
    expect(
      await codeOf(
        client.addMediaFile({
          ...artUpload,
          audioTracks: [
            {
              streamIndex: 0,
              language: 'en',
              channels: 2,
              objectId: art.objectId,
            },
          ],
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(artUpload.objectId)).toBe(false)
    expect(gateway.objects.has(art.objectId)).toBe(true)
    expect(await getActiveObjectClaim(database.db, art.objectId)).not.toBeNull()

    // Duplicate streamIndex releases uploaded object.
    const dupIndexUpload = await prepareSharedCinemaUpload(superAdmin, mp4, {
      filename: 'dup-index.mp4',
    })
    expect(
      await codeOf(
        client.addMediaFile({
          ...dupIndexUpload,
          audioTracks: [
            { streamIndex: 1, language: 'en', channels: 2 },
            { streamIndex: 1, language: 'es', channels: 2 },
          ],
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(dupIndexUpload.objectId)).toBe(false)

    // Non-positive channels releases uploaded object.
    const zeroChanUpload = await prepareSharedCinemaUpload(superAdmin, mp4, {
      filename: 'zero-chan.mp4',
    })
    expect(
      await codeOf(
        client.addMediaFile({
          ...zeroChanUpload,
          audioTracks: [{ streamIndex: 0, language: 'en', channels: 0 }],
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(zeroChanUpload.objectId)).toBe(false)
  })

  it('claims audio rendition reservations submitted on AudioTrackInput', async () => {
    const videoUpload = await prepareSharedCinemaUpload(
      superAdmin,
      ftypBytes('isom', ['isom', 'iso2', 'avc1', 'mp41'], 512),
      { filename: 'with-reserved-audio.mp4', sizeBytes: 4_000n },
    )
    const audio1 = await prepareSharedCinemaUpload(
      superAdmin,
      ftypBytes('isom', ['isom']),
      { filename: 'with-reserved-audio.audio.1.mp4', sizeBytes: 500n },
    )

    const client = cinemaClient(app, superAdmin.headers)
    const res = await client.addMediaFile({
      ...videoUpload,
      audioTracks: [
        {
          streamIndex: 1,
          language: 'eng',
          label: 'English',
          codec: 'aac',
          channels: 2,
          isDefault: true,
          reservationId: audio1.reservationId,
          objectId: audio1.objectId,
        },
      ],
    })

    const tracks = await listAudioTracksByMediaFileId(database.db, res.file!.id)
    expect(tracks).toHaveLength(1)
    expect(tracks[0]).toMatchObject({
      streamIndex: 1,
      language: 'en',
      objectId: audio1.objectId,
    })

    const [claim] = await database.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, audio1.objectId))
    expect(claim?.releasedAt).toBeNull()
    expect(claim?.app).toBe('cinema')
  })

  it('stores an optional demuxed MP4 HLS video object and rejects invalid or conflicting HLS video uploads', async () => {
    const mp4 = ftypBytes('isom', ['isom', 'iso2', 'avc1', 'mp41'], 512)
    const mov = ftypBytes('qt  ', ['qt  '])
    const videoUpload = await prepareSharedCinemaUpload(superAdmin, mp4, {
      filename: 'with-hls-video.mp4',
      sizeBytes: 4_000n,
    })
    const hlsVideoUpload = await prepareSharedCinemaUpload(superAdmin, mp4, {
      filename: 'with-hls-video.video.mp4',
      sizeBytes: 3_000n,
    })

    const client = cinemaClient(app, superAdmin.headers)
    const added = await client.addMediaFile({
      ...videoUpload,
      hlsVideoReservationId: hlsVideoUpload.reservationId,
      hlsVideoObjectId: hlsVideoUpload.objectId,
    })

    const stored = await getMediaFileById(database.db, added.file!.id)
    expect(stored?.file.hlsVideoObjectId).toBe(hlsVideoUpload.objectId)
    const stream = await client.getMediaFileStream({
      mediaFileId: added.file!.id,
    })
    expect(stream.hasHlsVideo).toBe(true)

    // Unpaired HLS video arguments reject and release newly uploaded primary and audio objects.
    const unpairedMain = await prepareSharedCinemaUpload(superAdmin, mp4, {
      filename: 'unpaired.mp4',
    })
    const unpairedAudio = await prepareSharedCinemaUpload(superAdmin, mp4, {
      filename: 'unpaired.audio.mp4',
    })
    expect(
      await codeOf(
        client.addMediaFile({
          ...unpairedMain,
          hlsVideoReservationId: randomUUID(),
          hlsVideoObjectId: '',
          audioTracks: [
            {
              streamIndex: 1,
              language: 'en',
              channels: 2,
              reservationId: unpairedAudio.reservationId,
              objectId: unpairedAudio.objectId,
            },
          ],
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(unpairedMain.objectId)).toBe(false)
    expect(gateway.objects.has(unpairedAudio.objectId)).toBe(false)

    // QuickTime MOV is rejected for hls_video_object_id and both objects are released.
    const movMain = await prepareSharedCinemaUpload(superAdmin, mp4, {
      filename: 'mov-hls-main.mp4',
    })
    const movHls = await prepareSharedCinemaUpload(superAdmin, mov, {
      filename: 'mov-hls.mov',
    })
    expect(
      await codeOf(
        client.addMediaFile({
          ...movMain,
          hlsVideoReservationId: movHls.reservationId,
          hlsVideoObjectId: movHls.objectId,
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(movMain.objectId)).toBe(false)
    expect(gateway.objects.has(movHls.objectId)).toBe(false)

    // Reusing an existing HLS video object ID on another file fails with AlreadyExists without releasing it.
    const conflictMain = await prepareSharedCinemaUpload(superAdmin, mp4, {
      filename: 'conflict-hls-main.mp4',
    })
    const conflictRes = await iamClient(app, superAdmin.headers).prepareUpload({
      app: App.CINEMA,
      sizeBytes: 3_000n,
      sharedLibrary: true,
      manifestHash: TEST_MANIFEST_HASH,
    })
    expect(
      await codeOf(
        client.addMediaFile({
          ...conflictMain,
          hlsVideoReservationId: conflictRes.reservationId,
          hlsVideoObjectId: hlsVideoUpload.objectId,
        }),
      ),
    ).toBe(Code.AlreadyExists)
    expect(gateway.objects.has(conflictMain.objectId)).toBe(false)
    expect(gateway.objects.has(hlsVideoUpload.objectId)).toBe(true)
  })
})

describe('ListMediaFiles', () => {
  async function addSample(filename: string, sizeBytes: bigint, addedAt: Date) {
    const upload = await prepareSharedCinemaUpload(
      superAdmin,
      ftypBytes('isom', ['isom']),
      { filename, sizeBytes },
    )
    const res = await cinemaClient(app, superAdmin.headers).addMediaFile(upload)
    await database.db
      .update(cinemaMediaFiles)
      .set({ addedAt })
      .where(eq(cinemaMediaFiles.id, res.file!.id))
    return res.file!
  }

  async function collectAllPages(
    client: Client<typeof CinemaService>,
    filter: MediaFileFilter,
    pageSize: number,
  ) {
    const items = []
    let pageToken = ''
    do {
      const page = await client.listMediaFiles({ filter, pageSize, pageToken })
      expect(page.files.length).toBeLessThanOrEqual(pageSize)
      items.push(...page.files)
      pageToken = page.nextPageToken
    } while (pageToken)
    return items
  }

  it('filters by all, unspecified, unmatched, and matched with movie and episode joins', async () => {
    const t0 = new Date('2026-01-01T00:00:00.100Z')
    const f1 = await addSample('unmatched-1.mp4', 100n, t0)
    const f2 = await addSample('movie-1.mp4', 200n, t0)
    const f3 = await addSample(
      'unmatched-2.mp4',
      300n,
      new Date('2026-01-01T00:00:01.000Z'),
    )
    const f4 = await addSample(
      'episode-1.mp4',
      400n,
      new Date('2026-01-01T00:00:02.000Z'),
    )
    const f5 = await addSample(
      'movie-no-year.mp4',
      500n,
      new Date('2026-01-01T00:00:03.000Z'),
    )

    const [movie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: 693134,
        title: 'Dune: Part Two',
        releaseYear: 2024,
      })
      .returning()
    const [movieNoYear] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: 999999,
        title: 'Untitled',
        releaseYear: null,
      })
      .returning()
    const [series] = await database.db
      .insert(cinemaSeries)
      .values({
        tmdbId: 95396,
        title: 'Severance',
        firstAirYear: 2022,
      })
      .returning()
    const [episode] = await database.db
      .insert(cinemaEpisodes)
      .values({
        seriesId: series!.id,
        tmdbId: 3328759,
        seasonNumber: 1,
        episodeNumber: 1,
        title: 'Good News About Hell',
      })
      .returning()

    await database.db
      .update(cinemaMediaFiles)
      .set({ movieId: movie!.id })
      .where(eq(cinemaMediaFiles.id, f2.id))
    await database.db
      .update(cinemaMediaFiles)
      .set({ episodeId: episode!.id })
      .where(eq(cinemaMediaFiles.id, f4.id))
    await database.db
      .update(cinemaMediaFiles)
      .set({ movieId: movieNoYear!.id })
      .where(eq(cinemaMediaFiles.id, f5.id))

    const client = cinemaClient(app, superAdmin.headers)

    const allDefault = await client.listMediaFiles({
      filter: MediaFileFilter.UNSPECIFIED,
      pageSize: MAX_PAGE_SIZE,
    })
    const allExplicit = await client.listMediaFiles({
      filter: MediaFileFilter.ALL,
      pageSize: MAX_PAGE_SIZE,
    })
    expect(allDefault.files).toEqual(allExplicit.files)
    expect(allDefault.files).toHaveLength(5)
    expect(allDefault.nextPageToken).toBe('')

    const unmatched = await client.listMediaFiles({
      filter: MediaFileFilter.UNMATCHED,
    })
    expect(unmatched.files.map((f) => f.id)).toEqual([f1.id, f3.id])
    expect(unmatched.files.every((f) => f.match.case === undefined)).toBe(true)

    const matched = await client.listMediaFiles({
      filter: MediaFileFilter.MATCHED,
    })
    expect(matched.files.map((f) => f.id)).toEqual([f2.id, f4.id, f5.id])
    expect(matched.files[0]).toMatchObject({
      id: f2.id,
      sizeBytes: 200n,
      match: {
        case: 'movie',
        value: {
          movieId: movie!.id,
          tmdbId: 693134,
          title: 'Dune: Part Two',
          releaseYear: 2024,
        },
      },
    })
    expect(matched.files[1]).toMatchObject({
      id: f4.id,
      sizeBytes: 400n,
      match: {
        case: 'episode',
        value: {
          seriesId: series!.id,
          episodeId: episode!.id,
          tmdbSeriesId: 95396,
          seriesTitle: 'Severance',
          seasonNumber: 1,
          episodeNumber: 1,
          episodeTitle: 'Good News About Hell',
        },
      },
    })
    expect(matched.files[2]?.match).toMatchObject({
      case: 'movie',
      value: {
        movieId: movieNoYear!.id,
        tmdbId: 999999,
        title: 'Untitled',
        releaseYear: 0,
      },
    })

    // Cursor paging across every filter (including tied addedAt on f1 and f2).
    const pagedAll = await collectAllPages(client, MediaFileFilter.ALL, 2)
    expect(pagedAll.map((f) => f.id)).toEqual(
      allExplicit.files.map((f) => f.id),
    )
    expect(new Set(pagedAll.map((f) => f.id)).size).toBe(5)

    const pagedUnmatched = await collectAllPages(
      client,
      MediaFileFilter.UNMATCHED,
      1,
    )
    expect(pagedUnmatched.map((f) => f.id)).toEqual([f1.id, f3.id])

    const pagedMatched = await collectAllPages(
      client,
      MediaFileFilter.MATCHED,
      2,
    )
    expect(pagedMatched.map((f) => f.id)).toEqual([f2.id, f4.id, f5.id])

    const moviesOnly = await client.listMediaFiles({
      filter: MediaFileFilter.MOVIES,
    })
    expect(moviesOnly.files.map((f) => f.id)).toEqual([f2.id, f5.id])

    const bySeries = await client.listMediaFiles({ seriesId: series!.id })
    expect(bySeries.files.map((f) => f.id)).toEqual([f4.id])

    const byMovieTitle = await client.listMediaFiles({
      filter: MediaFileFilter.MOVIES,
      query: 'part two',
    })
    expect(byMovieTitle.files.map((f) => f.id)).toEqual([f2.id])

    const bySeriesTitle = await client.listMediaFiles({ query: 'severance' })
    expect(bySeriesTitle.files.map((f) => f.id)).toEqual([f4.id])

    // Read-only RPC also works via HTTP GET.
    const viaGet = await cinemaClient(app, superAdmin.headers, {
      useHttpGet: true,
    }).listMediaFiles({ filter: MediaFileFilter.MATCHED })
    expect(viaGet.files.map((f) => f.id)).toEqual([f2.id, f4.id, f5.id])
  })

  it('searches filenames case-insensitively, takes wildcards literally, and pages through results', async () => {
    const t0 = new Date('2026-01-01T00:00:00.000Z')
    const dune1 = await addSample('Dune.2021.mp4', 100n, t0)
    const dune2 = await addSample(
      'dune.part.two.mp4',
      200n,
      new Date('2026-01-01T00:00:01.000Z'),
    )
    const percent = await addSample(
      '100%_real.mp4',
      300n,
      new Date('2026-01-01T00:00:02.000Z'),
    )
    await addSample('severance.mp4', 400n, new Date('2026-01-01T00:00:03.000Z'))

    const client = cinemaClient(app, superAdmin.headers)

    const first = await client.listMediaFiles({ query: '  DUNE ', pageSize: 1 })
    expect(first.files.map((f) => f.id)).toEqual([dune1.id])
    const second = await client.listMediaFiles({
      query: 'dune',
      pageSize: 1,
      pageToken: first.nextPageToken,
    })
    expect(second.files.map((f) => f.id)).toEqual([dune2.id])
    expect(second.nextPageToken).toBe('')

    const literal = await client.listMediaFiles({ query: '%_' })
    expect(literal.files.map((f) => f.id)).toEqual([percent.id])

    const none = await client.listMediaFiles({
      query: 'dune',
      filter: MediaFileFilter.MATCHED,
    })
    expect(none.files).toEqual([])

    const blank = await client.listMediaFiles({ query: '   ' })
    expect(blank.files).toHaveLength(4)
  })

  it('rejects invalid page tokens, negative page size, and unknown filter values', async () => {
    const client = cinemaClient(app, superAdmin.headers)
    const nonUuidToken = Buffer.from(
      JSON.stringify({ c: '2026-01-01T00:00:00.000Z', i: 'not-a-uuid' }),
    ).toString('base64url')

    expect(await codeOf(client.listMediaFiles({ pageToken: 'garbage' }))).toBe(
      Code.InvalidArgument,
    )
    expect(
      await codeOf(client.listMediaFiles({ pageToken: nonUuidToken })),
    ).toBe(Code.InvalidArgument)
    expect(await codeOf(client.listMediaFiles({ pageSize: -1 }))).toBe(
      Code.InvalidArgument,
    )
    expect(
      await codeOf(client.listMediaFiles({ filter: 99 as MediaFileFilter })),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(client.listMediaFiles({ seriesId: 'not-a-uuid' })),
    ).toBe(Code.InvalidArgument)
  })
})

describe('GetMediaFileStream', () => {
  it('returns a signed stream URL and ordered audio tracks, and supports HTTP GET', async () => {
    const upload = await prepareSharedCinemaUpload(
      superAdmin,
      ftypBytes('isom', ['isom', 'iso2', 'avc1', 'mp41'], 512),
      { filename: 'streamable.mp4', sizeBytes: 2_048n },
    )
    const client = cinemaClient(app, superAdmin.headers)
    const added = await client.addMediaFile({
      ...upload,
      audioTracks: [
        {
          streamIndex: 2,
          language: 'eng',
          label: 'English',
          codec: 'aac',
          channels: 2,
          isDefault: false,
        },
        {
          streamIndex: 1,
          language: 'tur',
          label: 'Turkish',
          codec: 'aac',
          channels: 6,
          isDefault: true,
        },
      ],
    })

    const stream = await client.getMediaFileStream({
      mediaFileId: added.file!.id,
    })
    expect(stream.url).toContain(upload.objectId)
    expect(new URL(stream.url).searchParams.get('token')).toBeTruthy()
    expect(stream.expiresAt).toBeDefined()
    expect(stream.hasHlsVideo).toBe(false)
    expect(
      stream.audioTracks.map((t) => ({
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
        language: 'tr',
        label: 'Turkish',
        codec: 'aac',
        channels: 6,
        isDefault: true,
      },
      {
        streamIndex: 2,
        language: 'en',
        label: 'English',
        codec: 'aac',
        channels: 2,
        isDefault: false,
      },
    ])

    const viaGet = await cinemaClient(app, superAdmin.headers, {
      useHttpGet: true,
    }).getMediaFileStream({ mediaFileId: added.file!.id })
    expect(viaGet.url).toContain(upload.objectId)
    expect(viaGet.audioTracks).toHaveLength(2)
  })

  it('rejects bad media_file_id and returns NotFound for unknown files', async () => {
    const client = cinemaClient(app, superAdmin.headers)
    expect(await codeOf(client.getMediaFileStream({ mediaFileId: '' }))).toBe(
      Code.InvalidArgument,
    )
    expect(
      await codeOf(client.getMediaFileStream({ mediaFileId: 'not-a-uuid' })),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(client.getMediaFileStream({ mediaFileId: randomUUID() })),
    ).toBe(Code.NotFound)
  })
})

describe('UpdateMediaFileAudio', () => {
  const validMp4 = ftypBytes('isom', ['isom', 'iso2', 'avc1', 'mp41'], 512)
  const validMov = ftypBytes('qt  ', ['qt  '])
  const validVtt = Buffer.from(
    'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n',
  )

  it('records single-audio metadata without swapping or releasing the video object', async () => {
    const upload = await prepareSharedCinemaUpload(superAdmin, validMp4, {
      filename: 'single-audio.mp4',
      sizeBytes: 3_000n,
    })
    const client = cinemaClient(app, superAdmin.headers)
    const added = await client.addMediaFile(upload)

    const updated = await client.updateMediaFileAudio({
      mediaFileId: added.file!.id,
      audioTracks: [
        {
          streamIndex: 1,
          language: 'eng',
          label: ' English ',
          codec: ' aac ',
          channels: 2,
          isDefault: true,
        },
      ],
    })

    expect(updated.file).toMatchObject({
      id: added.file!.id,
      objectId: upload.objectId,
      filename: 'single-audio.mp4',
      sizeBytes: 3_000n,
      container: MediaContainer.MP4,
    })
    expect(updated.audioTracks).toHaveLength(1)
    expect(updated.audioTracks[0]).toMatchObject({
      streamIndex: 1,
      language: 'en',
      label: 'English',
      codec: 'aac',
      channels: 2,
      isDefault: true,
    })
    expect(gateway.objects.has(upload.objectId)).toBe(true)
    expect(gateway.deleted).not.toContain(upload.objectId)
  })

  it('swaps the video object in place and updates audio renditions while preserving ID, TMDB match, and subtitles', async () => {
    const originalUpload = await prepareSharedCinemaUpload(
      superAdmin,
      validMov,
      { filename: 'Arrival.2016.mov', sizeBytes: 4_000n },
    )
    const client = cinemaClient(app, superAdmin.headers)
    const added = await client.addMediaFile(originalUpload)

    const [movie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: 329865,
        title: 'Arrival',
        releaseYear: 2016,
      })
      .returning()
    await database.db
      .update(cinemaMediaFiles)
      .set({ movieId: movie!.id })
      .where(eq(cinemaMediaFiles.id, added.file!.id))

    const subtitleUpload = await prepareSharedCinemaUpload(
      superAdmin,
      validVtt,
      { filename: 'en.vtt', mimeType: 'text/vtt' },
    )
    const addedSub = await client.addSubtitleTrack({
      mediaFileId: added.file!.id,
      reservationId: subtitleUpload.reservationId,
      objectId: subtitleUpload.objectId,
      language: 'en',
      label: 'English',
      isDefault: true,
      isForced: false,
    })

    const fmp4Upload = await prepareSharedCinemaUpload(superAdmin, validMp4, {
      filename: 'Arrival.2016.mp4',
      sizeBytes: 4_500n,
    })
    const rendition1 = await prepareSharedCinemaUpload(superAdmin, validMp4, {
      filename: 'Arrival.2016.audio.1.mp4',
      sizeBytes: 300n,
    })
    const rendition2 = await prepareSharedCinemaUpload(superAdmin, validMp4, {
      filename: 'Arrival.2016.audio.2.mp4',
      sizeBytes: 350n,
    })

    const updated = await client.updateMediaFileAudio({
      mediaFileId: added.file!.id,
      reservationId: fmp4Upload.reservationId,
      objectId: fmp4Upload.objectId,
      audioTracks: [
        {
          streamIndex: 2,
          language: 'eng',
          label: 'English',
          codec: 'aac',
          channels: 2,
          isDefault: false,
          reservationId: rendition2.reservationId,
          objectId: rendition2.objectId,
        },
        {
          streamIndex: 1,
          language: 'tur',
          label: 'Turkish',
          codec: 'aac',
          channels: 6,
          isDefault: true,
          reservationId: rendition1.reservationId,
          objectId: rendition1.objectId,
        },
      ],
    })

    // Preserves media_file_id, original filename, and TMDB movie match while updating object/container.
    // The size adds up every object the file owns: video, both audio renditions, and the subtitle.
    expect(updated.file).toMatchObject({
      id: added.file!.id,
      objectId: fmp4Upload.objectId,
      filename: 'Arrival.2016.mov',
      sizeBytes: 4_500n + 300n + 350n + BigInt(validVtt.byteLength),
      container: MediaContainer.MP4,
      match: {
        case: 'movie',
        value: {
          movieId: movie!.id,
          tmdbId: 329865,
          title: 'Arrival',
          releaseYear: 2016,
        },
      },
    })
    expect(updated.audioTracks.map((t) => t.language)).toEqual(['tr', 'en'])

    // Subtitle tracks remain attached and untouched.
    const subs = await client.listSubtitleTracks({
      mediaFileId: added.file!.id,
    })
    expect(subs.tracks.map((t) => t.id)).toEqual([addedSub.track!.id])
    expect(gateway.objects.has(subtitleUpload.objectId)).toBe(true)

    // Old video object was released; new video and audio renditions stay live.
    expect(gateway.deleted).toContain(originalUpload.objectId)
    expect(gateway.objects.has(originalUpload.objectId)).toBe(false)
    expect(gateway.objects.has(fmp4Upload.objectId)).toBe(true)
    expect(gateway.objects.has(rendition1.objectId)).toBe(true)
    expect(gateway.objects.has(rendition2.objectId)).toBe(true)

    const [oldVideoClaim] = await database.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, originalUpload.objectId))
    expect(oldVideoClaim?.releasedAt).toBeInstanceOf(Date)

    // Replacing audio tracks again releases dropped renditions while keeping reused ones.
    const rendition3 = await prepareSharedCinemaUpload(superAdmin, validMp4, {
      filename: 'Arrival.2016.audio.3.mp4',
      sizeBytes: 320n,
    })
    const reupdated = await client.updateMediaFileAudio({
      mediaFileId: added.file!.id,
      audioTracks: [
        {
          streamIndex: 1,
          language: 'tr',
          label: 'Turkish',
          codec: 'aac',
          channels: 6,
          isDefault: true,
          objectId: rendition1.objectId,
        },
        {
          streamIndex: 2,
          language: 'fr',
          label: 'French',
          codec: 'aac',
          channels: 2,
          isDefault: false,
          reservationId: rendition3.reservationId,
          objectId: rendition3.objectId,
        },
      ],
    })

    expect(gateway.objects.has(rendition1.objectId)).toBe(true)
    expect(gateway.objects.has(rendition3.objectId)).toBe(true)
    expect(gateway.objects.has(rendition2.objectId)).toBe(false)
    expect(gateway.deleted).toContain(rendition2.objectId)

    // Track IDs stay stable per stream index so open HLS sessions keep working.
    const idsByStream = (tracks: typeof updated.audioTracks) =>
      Object.fromEntries(tracks.map((t) => [t.streamIndex, t.id]))
    expect(idsByStream(reupdated.audioTracks)).toEqual(
      idsByStream(updated.audioTracks),
    )
  })

  it('logs a failed upload claim while rejecting a mismatched audio update', async () => {
    const client = cinemaClient(app, superAdmin.headers)
    const existing = await client.addMediaFile(
      await prepareSharedCinemaUpload(superAdmin, validMp4, {
        filename: 'existing-claim-log.mp4',
        sizeBytes: 1_000n,
      }),
    )
    const logs = captureLogs()

    const code = await codeOf(
      client.updateMediaFileAudio({
        mediaFileId: existing.file!.id,
        reservationId: randomUUID(),
        objectId: '',
        audioTracks: [
          {
            streamIndex: 1,
            language: 'en',
            channels: 2,
            reservationId: randomUUID(),
            objectId: 'no-such-object',
          },
        ],
      }),
    )

    expect(code).toBe(Code.InvalidArgument)
    expect(logs.lines('error')).toContainEqual(
      expect.objectContaining({
        msg: expect.stringContaining('claiming uploads failed'),
      }),
    )
    logs.restore()
  })

  it('rejects partial swap arguments, bad containers, invalid audio tracks, and missing files while cleaning up new objects', async () => {
    const client = cinemaClient(app, superAdmin.headers)
    const existing = await client.addMediaFile(
      await prepareSharedCinemaUpload(superAdmin, validMp4, {
        filename: 'existing.mp4',
        sizeBytes: 1_000n,
      }),
    )

    // Mismatched reservation_id / object_id rejects and releases any newly uploaded audio rendition.
    const orphanAudio = await prepareSharedCinemaUpload(superAdmin, validMp4, {
      filename: 'orphan.audio.mp4',
      sizeBytes: 100n,
    })
    expect(
      await codeOf(
        client.updateMediaFileAudio({
          mediaFileId: existing.file!.id,
          reservationId: randomUUID(),
          objectId: '',
          audioTracks: [
            {
              streamIndex: 1,
              language: 'en',
              channels: 2,
              reservationId: orphanAudio.reservationId,
              objectId: orphanAudio.objectId,
            },
          ],
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(orphanAudio.objectId)).toBe(false)

    expect(
      await codeOf(
        client.updateMediaFileAudio({
          mediaFileId: existing.file!.id,
          reservationId: '',
          objectId: 'some-object-id',
        }),
      ),
    ).toBe(Code.InvalidArgument)

    // Invalid language releases both the newly swapped video and newly uploaded audio rendition.
    const badLangVideo = await prepareSharedCinemaUpload(superAdmin, validMp4, {
      filename: 'bad-lang-swap.mp4',
      sizeBytes: 1_200n,
    })
    const badLangAudio = await prepareSharedCinemaUpload(superAdmin, validMp4, {
      filename: 'bad-lang-audio.mp4',
      sizeBytes: 120n,
    })
    expect(
      await codeOf(
        client.updateMediaFileAudio({
          mediaFileId: existing.file!.id,
          reservationId: badLangVideo.reservationId,
          objectId: badLangVideo.objectId,
          audioTracks: [
            {
              streamIndex: 1,
              language: 'not_a_tag!',
              channels: 2,
              reservationId: badLangAudio.reservationId,
              objectId: badLangAudio.objectId,
            },
          ],
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(badLangVideo.objectId)).toBe(false)
    expect(gateway.objects.has(badLangAudio.objectId)).toBe(false)
    expect(gateway.objects.has(existing.file!.objectId)).toBe(true)

    // Missing media file releases both newly uploaded video and audio rendition objects.
    const missingFileVideo = await prepareSharedCinemaUpload(
      superAdmin,
      validMp4,
      { filename: 'missing-target.mp4', sizeBytes: 1_200n },
    )
    const missingFileAudio = await prepareSharedCinemaUpload(
      superAdmin,
      validMp4,
      { filename: 'missing-target-audio.mp4', sizeBytes: 120n },
    )
    expect(
      await codeOf(
        client.updateMediaFileAudio({
          mediaFileId: randomUUID(),
          reservationId: missingFileVideo.reservationId,
          objectId: missingFileVideo.objectId,
          audioTracks: [
            {
              streamIndex: 1,
              language: 'en',
              channels: 2,
              reservationId: missingFileAudio.reservationId,
              objectId: missingFileAudio.objectId,
            },
          ],
        }),
      ),
    ).toBe(Code.NotFound)
    expect(gateway.objects.has(missingFileVideo.objectId)).toBe(false)
    expect(gateway.objects.has(missingFileAudio.objectId)).toBe(false)

    // Non-MP4/MOV video swap fails with UnsupportedMediaFormatError and releases new objects.
    const mkvSwap = await prepareSharedCinemaUpload(
      superAdmin,
      ebmlBytes('matroska'),
      { filename: 'fake.mp4', sizeBytes: 1_024n },
    )
    const mkvErr = await catchConnectError(
      client.updateMediaFileAudio({
        mediaFileId: existing.file!.id,
        reservationId: mkvSwap.reservationId,
        objectId: mkvSwap.objectId,
        audioTracks: [{ streamIndex: 1, language: 'en', channels: 2 }],
      }),
    )
    expect(mkvErr?.code).toBe(Code.InvalidArgument)
    expect(mkvErr?.findDetails(UnsupportedMediaFormatErrorSchema)).toHaveLength(
      1,
    )
    expect(gateway.objects.has(mkvSwap.objectId)).toBe(false)
    expect(gateway.objects.has(existing.file!.objectId)).toBe(true)

    // Swapping with an object already owned by another media file fails with AlreadyExists without releasing it.
    const otherFile = await client.addMediaFile(
      await prepareSharedCinemaUpload(superAdmin, validMp4, {
        filename: 'other.mp4',
        sizeBytes: 1_000n,
      }),
    )
    const conflictingRes = await iamClient(
      app,
      superAdmin.headers,
    ).prepareUpload({
      app: App.CINEMA,
      sizeBytes: 1_000n,
      sharedLibrary: true,
      manifestHash: TEST_MANIFEST_HASH,
    })
    expect(
      await codeOf(
        client.updateMediaFileAudio({
          mediaFileId: existing.file!.id,
          reservationId: conflictingRes.reservationId,
          objectId: otherFile.file!.objectId,
        }),
      ),
    ).toBe(Code.AlreadyExists)
    expect(gateway.objects.has(otherFile.file!.objectId)).toBe(true)
  })

  it('updates hls_video_object_id in place without swapping object_id and releases replaced HLS video objects', async () => {
    const originalUpload = await prepareSharedCinemaUpload(
      superAdmin,
      validMp4,
      {
        filename: 'Silicon.Valley.S02E01.mp4',
        sizeBytes: 5_000n,
      },
    )
    const client = cinemaClient(app, superAdmin.headers)
    const added = await client.addMediaFile(originalUpload)

    const hlsVideo1 = await prepareSharedCinemaUpload(superAdmin, validMp4, {
      filename: 'Silicon.Valley.S02E01.video.mp4',
      sizeBytes: 4_000n,
    })
    const audio1 = await prepareSharedCinemaUpload(superAdmin, validMp4, {
      filename: 'Silicon.Valley.S02E01.audio.1.mp4',
      sizeBytes: 300n,
    })
    const audio2 = await prepareSharedCinemaUpload(superAdmin, validMp4, {
      filename: 'Silicon.Valley.S02E01.audio.2.mp4',
      sizeBytes: 320n,
    })

    const updated = await client.updateMediaFileAudio({
      mediaFileId: added.file!.id,
      hlsVideoReservationId: hlsVideo1.reservationId,
      hlsVideoObjectId: hlsVideo1.objectId,
      audioTracks: [
        {
          streamIndex: 1,
          language: 'en',
          label: 'English',
          codec: 'aac',
          channels: 2,
          isDefault: true,
          reservationId: audio1.reservationId,
          objectId: audio1.objectId,
        },
        {
          streamIndex: 2,
          language: 'es',
          label: 'Spanish',
          codec: 'aac',
          channels: 2,
          isDefault: false,
          reservationId: audio2.reservationId,
          objectId: audio2.objectId,
        },
      ],
    })

    expect(updated.file?.objectId).toBe(originalUpload.objectId)
    expect(gateway.objects.has(originalUpload.objectId)).toBe(true)
    expect(gateway.objects.has(hlsVideo1.objectId)).toBe(true)

    const afterFirst = await getMediaFileById(database.db, added.file!.id)
    expect(afterFirst?.file.hlsVideoObjectId).toBe(hlsVideo1.objectId)
    expect(
      (await client.getMediaFileStream({ mediaFileId: added.file!.id }))
        .hasHlsVideo,
    ).toBe(true)

    // Replacing hls_video_object_id releases the old HLS video object post-commit.
    const hlsVideo2 = await prepareSharedCinemaUpload(superAdmin, validMp4, {
      filename: 'Silicon.Valley.S02E01.video.v2.mp4',
      sizeBytes: 4_100n,
    })
    await client.updateMediaFileAudio({
      mediaFileId: added.file!.id,
      hlsVideoReservationId: hlsVideo2.reservationId,
      hlsVideoObjectId: hlsVideo2.objectId,
      audioTracks: [
        {
          streamIndex: 1,
          language: 'en',
          label: 'English',
          codec: 'aac',
          channels: 2,
          isDefault: true,
          objectId: audio1.objectId,
        },
        {
          streamIndex: 2,
          language: 'es',
          label: 'Spanish',
          codec: 'aac',
          channels: 2,
          isDefault: false,
          objectId: audio2.objectId,
        },
      ],
    })

    expect(gateway.deleted).toContain(hlsVideo1.objectId)
    expect(gateway.objects.has(hlsVideo1.objectId)).toBe(false)
    expect(gateway.objects.has(hlsVideo2.objectId)).toBe(true)
    expect(gateway.objects.has(originalUpload.objectId)).toBe(true)

    // Rejecting unpaired or non-MP4 HLS video uploads cleans up new objects without disturbing live ones.
    const movHls = await prepareSharedCinemaUpload(superAdmin, validMov, {
      filename: 'bad-hls.mov',
      sizeBytes: 500n,
    })
    expect(
      await codeOf(
        client.updateMediaFileAudio({
          mediaFileId: added.file!.id,
          hlsVideoReservationId: movHls.reservationId,
          hlsVideoObjectId: movHls.objectId,
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(gateway.objects.has(movHls.objectId)).toBe(false)
    expect(gateway.objects.has(hlsVideo2.objectId)).toBe(true)

    // Swapping the main video without a new HLS video drops the HLS copy cut from the old file.
    const newMain = await prepareSharedCinemaUpload(superAdmin, validMp4, {
      filename: 'Silicon.Valley.S02E01.recut.mp4',
      sizeBytes: 5_100n,
    })
    await client.updateMediaFileAudio({
      mediaFileId: added.file!.id,
      reservationId: newMain.reservationId,
      objectId: newMain.objectId,
    })
    const afterSwap = await getMediaFileById(database.db, added.file!.id)
    expect(afterSwap?.file.objectId).toBe(newMain.objectId)
    expect(afterSwap?.file.hlsVideoObjectId).toBeNull()
    expect(gateway.deleted).toContain(hlsVideo2.objectId)
    expect(gateway.objects.has(hlsVideo2.objectId)).toBe(false)
  })
})

describe('DeleteMediaFile', () => {
  async function addMp4(filename: string, sizeBytes = 512n) {
    const upload = await prepareSharedCinemaUpload(
      superAdmin,
      ftypBytes('isom', ['isom', 'iso2', 'avc1', 'mp41'], 512),
      { filename, sizeBytes },
    )
    const res = await cinemaClient(app, superAdmin.headers).addMediaFile(upload)
    return res.file!
  }

  it('deletes an unmatched file, releases its claim, and removes it from Gateway and ListMediaFiles', async () => {
    const file = await addMp4('unmatched.mp4', 1024n)

    // A Super-Admin without a household can also delete shared library files.
    await cinemaClient(app, otherSuperAdmin.headers).deleteMediaFile({
      mediaFileId: file.id,
    })

    expect(gateway.deleted).toContain(file.objectId)
    expect(gateway.objects.has(file.objectId)).toBe(false)
    expect(await getMediaFileById(database.db, file.id)).toBeNull()

    const [claim] = await database.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, file.objectId))
    expect(claim?.releasedAt).toBeInstanceOf(Date)

    const listed = await cinemaClient(app, superAdmin.headers).listMediaFiles(
      {},
    )
    expect(listed.files).toHaveLength(0)

    const [hh] = await database.db
      .select()
      .from(iamHouseholds)
      .where(eq(iamHouseholds.householdId, householdId))
    expect(hh?.usedBytes).toBe(0n)
  })

  it('succeeds when deleting an already-deleted or unknown file ID and rejects bad IDs', async () => {
    const file = await addMp4('twice.mp4')
    const client = cinemaClient(app, superAdmin.headers)

    await client.deleteMediaFile({ mediaFileId: file.id })
    await expect(
      client.deleteMediaFile({ mediaFileId: file.id }),
    ).resolves.toEqual(expect.objectContaining({}))
    await expect(
      client.deleteMediaFile({ mediaFileId: randomUUID() }),
    ).resolves.toEqual(expect.objectContaining({}))

    expect(await codeOf(client.deleteMediaFile({ mediaFileId: '' }))).toBe(
      Code.InvalidArgument,
    )
    expect(await codeOf(client.deleteMediaFile({ mediaFileId: '   ' }))).toBe(
      Code.InvalidArgument,
    )
    expect(
      await codeOf(client.deleteMediaFile({ mediaFileId: 'not-a-uuid' })),
    ).toBe(Code.InvalidArgument)
    expect(await deleteMediaFile(database.db, 'not-a-uuid')).toBeNull()
  })

  it('releases HLS video and audio rendition objects and cascades audio_tracks rows on delete', async () => {
    const upload = await prepareSharedCinemaUpload(
      superAdmin,
      ftypBytes('isom', ['isom', 'iso2', 'avc1', 'mp41'], 512),
      { filename: 'with-audio.mp4', sizeBytes: 1024n },
    )
    const hlsVideoUpload = await prepareSharedCinemaUpload(
      superAdmin,
      ftypBytes('isom', ['isom', 'iso2', 'avc1', 'mp41'], 512),
      { filename: 'with-audio.video.mp4', sizeBytes: 768n },
    )
    const rendition = await prepareSharedCinemaUpload(
      superAdmin,
      ftypBytes('isom', ['isom']),
      { filename: 'audio-es.m4a' },
    )

    const client = cinemaClient(app, superAdmin.headers)
    const added = await client.addMediaFile({
      ...upload,
      hlsVideoReservationId: hlsVideoUpload.reservationId,
      hlsVideoObjectId: hlsVideoUpload.objectId,
      audioTracks: [
        {
          streamIndex: 0,
          language: 'en',
          label: 'English',
          codec: 'aac',
          channels: 2,
          isDefault: true,
        },
        {
          streamIndex: 1,
          language: 'es',
          label: 'Spanish',
          codec: 'aac',
          channels: 2,
          isDefault: false,
          reservationId: rendition.reservationId,
          objectId: rendition.objectId,
        },
      ],
    })

    await client.deleteMediaFile({ mediaFileId: added.file!.id })

    expect(gateway.deleted).toContain(added.file!.objectId)
    expect(gateway.deleted).toContain(hlsVideoUpload.objectId)
    expect(gateway.deleted).toContain(rendition.objectId)
    expect(gateway.objects.has(hlsVideoUpload.objectId)).toBe(false)
    expect(gateway.objects.has(rendition.objectId)).toBe(false)

    const [hlsVideoClaim] = await database.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, hlsVideoUpload.objectId))
    expect(hlsVideoClaim?.releasedAt).toBeInstanceOf(Date)

    const [renditionClaim] = await database.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, rendition.objectId))
    expect(renditionClaim?.releasedAt).toBeInstanceOf(Date)

    const remainingTracks = await database.db
      .select()
      .from(cinemaAudioTracks)
      .where(eq(cinemaAudioTracks.mediaFileId, added.file!.id))
    expect(remainingTracks).toHaveLength(0)
  })

  it('keeps the media file row when Gateway deletion fails so a retry completes cleanly', async () => {
    const file = await addMp4('retry-delete.mp4')
    const client = cinemaClient(app, superAdmin.headers)
    const deleteSpy = vi
      .spyOn(gateway, 'delete')
      .mockRejectedValueOnce(
        new ConnectError('gateway unavailable', Code.Unavailable),
      )

    try {
      expect(
        await codeOf(client.deleteMediaFile({ mediaFileId: file.id })),
      ).toBe(Code.Unavailable)
      expect(await getMediaFileById(database.db, file.id)).not.toBeNull()
      expect(gateway.objects.has(file.objectId)).toBe(true)

      await client.deleteMediaFile({ mediaFileId: file.id })
      expect(await getMediaFileById(database.db, file.id)).toBeNull()
      expect(gateway.objects.has(file.objectId)).toBe(false)

      const [claim] = await database.db
        .select()
        .from(iamObjectClaims)
        .where(eq(iamObjectClaims.objectId, file.objectId))
      expect(claim?.releasedAt).toBeInstanceOf(Date)
    } finally {
      deleteSpy.mockRestore()
    }
  })

  it('hides a movie from library lists after deleting its file but keeps it in Continue Watching and GetMovie as not available', async () => {
    const file = await addMp4('Dune.Part.Two.2024.mp4', 4_000n)
    const [movie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: 693134,
        title: 'Dune: Part Two',
        releaseYear: 2024,
      })
      .returning()
    await database.db
      .update(cinemaMediaFiles)
      .set({ movieId: movie!.id })
      .where(eq(cinemaMediaFiles.id, file.id))

    const viewer = cinemaClient(app, householdMember.headers)
    await viewer.reportProgress({
      target: { target: { case: 'movieId', value: movie!.id } },
      positionMs: 1_800_000n,
      durationMs: 7_200_000n,
    })

    const beforeHome = await viewer.getHome({})
    expect(recentlyAddedOf(beforeHome).map((entry) => entry.value.id)).toEqual([
      movie!.id,
    ])
    expect(continueWatchingOf(beforeHome)).toHaveLength(1)
    expect(cwMovie(continueWatchingOf(beforeHome)[0])?.available).toBe(true)

    await cinemaClient(app, superAdmin.headers).deleteMediaFile({
      mediaFileId: file.id,
    })

    expect(gateway.objects.has(file.objectId)).toBe(false)

    // Continue Watching keeps the movie with its metadata and progress, marked not available.
    const afterHome = await viewer.getHome({})
    expect(continueWatchingOf(afterHome)).toHaveLength(1)
    const evicted = continueWatchingOf(afterHome)[0]!
    expect(evicted.progress?.positionMs).toBe(1_800_000n)
    expect(evicted.item.case).toBe('movie')
    if (evicted.item.case === 'movie') {
      expect(evicted.item.value.id).toBe(movie!.id)
      expect(evicted.item.value.title).toBe('Dune: Part Two')
      expect(evicted.item.value.addedAt).toBeUndefined()
      expect(evicted.item.value.available).toBe(false)
    }
    expect(
      await codeOf(
        viewer.getPlayback({
          target: { target: { case: 'movieId', value: movie!.id } },
        }),
      ),
    ).toBe(Code.FailedPrecondition)

    // Library lists and Recently added hide the movie once no files remain.
    expect(afterHome.heroes).toHaveLength(0)
    expect(recentlyAddedOf(afterHome)).toHaveLength(0)
    expect((await viewer.listMovies({})).movies).toHaveLength(0)

    // The title page still loads the movie, marked not available, so it can be requested again.
    const evictedMovie = (await viewer.getMovie({ movieId: movie!.id })).movie
    expect(evictedMovie?.title).toBe('Dune: Part Two')
    expect(evictedMovie?.available).toBe(false)
    expect(evictedMovie?.addedAt).toBeUndefined()
    expect(evictedMovie?.progress?.positionMs).toBe(1_800_000n)

    // Catalog row and watch progress both survive.
    const [catalogMovie] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.id, movie!.id))
    expect(catalogMovie?.title).toBe('Dune: Part Two')

    const [savedProgress] = await database.db
      .select()
      .from(cinemaWatchProgress)
      .where(eq(cinemaWatchProgress.movieId, movie!.id))
    expect(savedProgress).toMatchObject({
      userId: householdMember.id,
      positionMs: 1_800_000n,
      durationMs: 7_200_000n,
      finished: false,
      watchCount: 0,
    })

    // Adding a replacement file brings the movie back with its saved watch progress.
    const replacement = await addMp4('Dune.Part.Two.2024.Remux.mp4', 8_000n)
    await database.db
      .update(cinemaMediaFiles)
      .set({ movieId: movie!.id })
      .where(eq(cinemaMediaFiles.id, replacement.id))

    const restored = await viewer.getMovie({ movieId: movie!.id })
    expect(restored.movie?.progress).toMatchObject({
      positionMs: 1_800_000n,
      durationMs: 7_200_000n,
      finished: false,
      watchCount: 0,
    })
    const restoredHome = await viewer.getHome({})
    expect(continueWatchingOf(restoredHome)).toHaveLength(1)
    expect(cwMovie(continueWatchingOf(restoredHome)[0])?.available).toBe(true)
    expect(restored.movie?.available).toBe(true)
  })

  it('hides an episode and then its series from library lists as files are deleted but keeps them on the series page and in Continue Watching', async () => {
    const [series] = await database.db
      .insert(cinemaSeries)
      .values({
        tmdbId: 95396,
        title: 'Severance',
        firstAirYear: 2022,
      })
      .returning()
    const [ep1] = await database.db
      .insert(cinemaEpisodes)
      .values({
        seriesId: series!.id,
        tmdbId: 3328759,
        seasonNumber: 1,
        episodeNumber: 1,
        title: 'Good News About Hell',
      })
      .returning()
    const [ep2] = await database.db
      .insert(cinemaEpisodes)
      .values({
        seriesId: series!.id,
        tmdbId: 3328760,
        seasonNumber: 1,
        episodeNumber: 2,
        title: 'Half Loop',
      })
      .returning()

    const file1 = await addMp4('Severance.S01E01.mp4', 1_000n)
    const file2 = await addMp4('Severance.S01E02.mp4', 1_200n)
    await database.db
      .update(cinemaMediaFiles)
      .set({ episodeId: ep1!.id })
      .where(eq(cinemaMediaFiles.id, file1.id))
    await database.db
      .update(cinemaMediaFiles)
      .set({ episodeId: ep2!.id })
      .where(eq(cinemaMediaFiles.id, file2.id))

    const viewer = cinemaClient(app, householdMember.headers)
    const admin = cinemaClient(app, superAdmin.headers)

    await viewer.setWatched({
      target: { target: { case: 'episodeId', value: ep1!.id } },
      watched: true,
    })
    await viewer.reportProgress({
      target: { target: { case: 'episodeId', value: ep2!.id } },
      positionMs: 600_000n,
      durationMs: 3_000_000n,
    })

    // Deleting episode 2 keeps it on the series page, marked not available.
    await admin.deleteMediaFile({ mediaFileId: file2.id })
    const partial = await viewer.getSeries({ seriesId: series!.id })
    expect(partial.series?.totalEpisodeCount).toBe(2)
    expect(partial.series?.watchedEpisodeCount).toBe(1)
    expect(
      partial.series?.seasons.flatMap((s) =>
        s.episodes.map((e) => [e.id, e.available]),
      ),
    ).toEqual([
      [ep1!.id, true],
      [ep2!.id, false],
    ])

    // The in-progress episode stays in Continue Watching, marked not available.
    const partialCw = continueWatchingOf(await viewer.getHome({}))
    expect(partialCw).toHaveLength(1)
    if (partialCw[0]?.item.case === 'episode') {
      const entry = partialCw[0].item.value
      expect(entry.seriesTitle).toBe('Severance')
      expect(entry.episode?.id).toBe(ep2!.id)
      expect(entry.episode?.title).toBe('Half Loop')
      expect(entry.episode?.addedAt).toBeUndefined()
      expect(entry.episode?.available).toBe(false)
    } else {
      expect.fail('expected an episode entry')
    }
    expect(partialCw[0]?.progress?.positionMs).toBe(600_000n)
    expect(
      await codeOf(
        viewer.getPlayback({
          target: { target: { case: 'episodeId', value: ep2!.id } },
        }),
      ),
    ).toBe(Code.FailedPrecondition)

    // Deleting the last episode hides the entire series from library lists, but Continue
    // Watching still shows the episode the viewer is on.
    await admin.deleteMediaFile({ mediaFileId: file1.id })
    const afterHome = await viewer.getHome({})
    expect(afterHome.heroes).toHaveLength(0)
    expect(continueWatchingOf(afterHome)).toHaveLength(1)
    expect(recentlyAddedOf(afterHome)).toHaveLength(0)
    expect((await viewer.listSeries({})).series).toHaveLength(0)
    const evictedSeries = (await viewer.getSeries({ seriesId: series!.id }))
      .series
    expect(evictedSeries?.addedAt).toBeUndefined()
    expect(
      evictedSeries?.seasons.flatMap((s) => s.episodes.map((e) => e.available)),
    ).toEqual([false, false])

    // Series, episode, and watch progress rows survive.
    const seriesRows = await database.db
      .select()
      .from(cinemaSeries)
      .where(eq(cinemaSeries.id, series!.id))
    expect(seriesRows).toHaveLength(1)

    const episodeRows = await database.db
      .select()
      .from(cinemaEpisodes)
      .where(eq(cinemaEpisodes.seriesId, series!.id))
    expect(episodeRows).toHaveLength(2)

    const [ep2Progress] = await database.db
      .select()
      .from(cinemaWatchProgress)
      .where(eq(cinemaWatchProgress.episodeId, ep2!.id))
    expect(ep2Progress).toMatchObject({
      userId: householdMember.id,
      positionMs: 600_000n,
      durationMs: 3_000_000n,
      finished: false,
    })

    // Re-attaching a file to episode 2 restores the series and its saved progress.
    const replacement = await addMp4('Severance.S01E02.v2.mp4', 1_500n)
    await database.db
      .update(cinemaMediaFiles)
      .set({ episodeId: ep2!.id })
      .where(eq(cinemaMediaFiles.id, replacement.id))

    const restored = await viewer.getSeries({ seriesId: series!.id })
    const restoredEp2 = restored.series?.seasons[0]?.episodes[1]
    expect(restoredEp2?.id).toBe(ep2!.id)
    expect(restoredEp2?.available).toBe(true)
    expect(restoredEp2?.progress).toMatchObject({
      positionMs: 600_000n,
      durationMs: 3_000_000n,
      finished: false,
    })
  })
})

describe('DeleteMediaFile against a running Gateway', () => {
  let gwDatabase: TestDatabase
  let gw: TestGateway
  let gwCtx: ModuleContext
  let gwApp: Hono
  let gwAdmin: TestUser

  beforeAll(async () => {
    ;[gwDatabase, gw] = await Promise.all([
      createTestDatabase(),
      startTestGateway(),
    ])
    await pushAllSchemas(gwDatabase)
    const storage = createStorageGateway({
      baseUrl: gw.baseUrl,
      serviceKey: TEST_ENV.LUMAVAULT_SERVICE_KEY,
    })
    gwCtx = createTestContext(gwDatabase, {
      env: { LUMAVAULT_GATEWAY_URL: gw.baseUrl },
      gateway: storage,
    })
    gwApp = createApp(gwCtx, await loadModules())

    gwAdmin = await signUp(gwCtx, 'gw-super@example.com')
    await gwDatabase.db
      .update(user)
      .set({ role: SUPER_ADMIN_ROLE })
      .where(eq(user.id, gwAdmin.id))
  }, 120_000)

  afterAll(async () => {
    gw?.stop()
    await gwDatabase?.drop()
  })

  it('deletes the object from the Storage Gateway and stays idempotent on repeat calls', async () => {
    const mp4 = ftypBytes('isom', ['isom', 'iso2', 'avc1', 'mp41'], 512)
    const sdk = new LumaVaultClient({ baseUrl: gw.baseUrl })
    const upload = await sdk.prepareUpload(mp4)
    const { reservationId, uploadTicket } = await iamClient(
      gwApp,
      gwAdmin.headers,
    ).prepareUpload({
      app: App.CINEMA,
      sizeBytes: BigInt(mp4.byteLength),
      sharedLibrary: true,
      manifestHash: upload.manifestHash,
    })

    const uploaded = await sdk.upload(upload, {
      namespace: Namespace.CINEMA,
      filename: 'gateway-delete.mp4',
      mimeType: 'video/mp4',
      ticket: uploadTicket,
    })

    const cinema = cinemaClient(gwApp, gwAdmin.headers)
    const added = await cinema.addMediaFile({
      reservationId,
      objectId: uploaded.id,
    })
    const mediaFileId = added.file!.id

    expect(await gwCtx.gateway.stat(uploaded.id)).not.toBeNull()
    const { ticket: readTicket } = await signObjectReadTicket(
      gwCtx,
      uploaded.id,
    )
    const streamUrl = sdk.streamUrl(uploaded.id, readTicket)
    const beforeStream = await fetch(streamUrl)
    expect(beforeStream.status).toBe(200)
    expect(new Uint8Array(await beforeStream.arrayBuffer())).toEqual(mp4)

    await cinema.deleteMediaFile({ mediaFileId })

    expect(await gwCtx.gateway.stat(uploaded.id)).toBeNull()
    expect((await fetch(streamUrl)).status).toBe(404)
    expect(await getMediaFileById(gwDatabase.db, mediaFileId)).toBeNull()

    const [claim] = await gwDatabase.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, uploaded.id))
    expect(claim?.releasedAt).toBeInstanceOf(Date)
    expect(await codeOf(signObjectReadTicket(gwCtx, uploaded.id))).toBe(
      Code.NotFound,
    )

    // Deleting the same file ID a second time succeeds.
    await expect(cinema.deleteMediaFile({ mediaFileId })).resolves.toEqual(
      expect.objectContaining({}),
    )
  })
})
