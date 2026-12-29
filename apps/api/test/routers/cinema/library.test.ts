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
  BackfillState,
  CinemaService,
  MediaFileFilter,
  MediaFileKind,
  type ContinueWatchingItem,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createHouseholdFor } from '#/auth/server-helpers.js'
import { RPC_INTERNAL_MESSAGE } from '#/constants.js'
import { deleteMediaFile } from '#/data/cinema/media-file/delete-media-file.js'
import { getMediaFileById } from '#/data/cinema/media-file/get-media-file.js'
import { createVideoVariant } from '#/data/cinema/video-variant/create-video-variant.js'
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
import { DELETE_BATCH_MAX_IDS } from '#/routers/cinema/constants.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { APP_NAMESPACE, signObjectReadTicket } from '#/services/quotas/index.js'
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
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import {
  ROOMY_DISK,
  startTestGateway,
  type TestGateway,
} from '#test/support/gateway.js'
import { iamClient } from '#test/support/rpc.js'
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

// Stores a library file whose HLS video is on the Gateway.
async function addFile(
  filename: string,
  sizeBytes = 512n,
  addedAt = new Date(),
): Promise<{ id: string; objectId: string }> {
  const [file] = await database.db
    .insert(cinemaMediaFiles)
    .values({ filename, addedAt })
    .returning()
  const objectId = await commitClaimed(filename, sizeBytes)
  await createVideoVariant(database.db, file!.id, objectId)
  return { id: file!.id, objectId }
}

async function commitClaimed(
  filename: string,
  sizeBytes: bigint,
): Promise<string> {
  const objectId = gateway.commit({
    filename,
    data: new Uint8Array(0),
    sizeBytes,
  })
  await database.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes: sizeBytes })
  return objectId
}

describe('Super-Admin access', () => {
  const calls: [
    string,
    (client: Client<typeof CinemaService>) => Promise<unknown>,
  ][] = [
    ['ListMediaFiles', (c) => c.listMediaFiles({})],
    [
      'DeleteMediaFiles',
      (c) => c.deleteMediaFiles({ mediaFileIds: [randomUUID()] }),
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

describe('ListMediaFiles', () => {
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

  it('shows a failed re-download only for a file its rule wanted replaced', async () => {
    const client = cinemaClient(app, superAdmin.headers)
    const { id } = await addFile('failed.mp4', 100n, new Date())
    const shownFor = async (backfillReason: 'old_rule' | 'missing_copies') => {
      await database.db
        .update(cinemaMediaFiles)
        .set({ backfillState: 'failed', backfillReason })
        .where(eq(cinemaMediaFiles.id, id))
      const { files } = await client.listMediaFiles({})
      return files.find((file) => file.id === id)!.backfillState
    }

    expect(await shownFor('old_rule')).toBe(BackfillState.FAILED)
    // It is current and plays, and only lacks copies.
    expect(await shownFor('missing_copies')).toBe(BackfillState.UNSPECIFIED)
  })

  it('filters by all, unspecified, unmatched, and matched with movie and episode joins', async () => {
    const t0 = new Date('2026-01-01T00:00:00.100Z')
    const f1 = await addFile('unmatched-1.mp4', 100n, t0)
    const f2 = await addFile('movie-1.mp4', 200n, t0)
    const f3 = await addFile(
      'unmatched-2.mp4',
      300n,
      new Date('2026-01-01T00:00:01.000Z'),
    )
    const f4 = await addFile(
      'episode-1.mp4',
      400n,
      new Date('2026-01-01T00:00:02.000Z'),
    )
    const f5 = await addFile(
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
      filename: 'movie-1.mp4',
      kind: MediaFileKind.ORIGINAL,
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
    const dune1 = await addFile('Dune.2021.mp4', 100n, t0)
    const dune2 = await addFile(
      'dune.part.two.mp4',
      200n,
      new Date('2026-01-01T00:00:01.000Z'),
    )
    const percent = await addFile(
      '100%_real.mp4',
      300n,
      new Date('2026-01-01T00:00:02.000Z'),
    )
    await addFile('severance.mp4', 400n, new Date('2026-01-01T00:00:03.000Z'))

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

describe('DeleteMediaFiles', () => {
  it('deletes an unmatched file, releases its claim, and removes it from Gateway and ListMediaFiles', async () => {
    const file = await addFile('unmatched.mp4', 1024n)

    // A Super-Admin without a household can also delete shared library files.
    await cinemaClient(app, otherSuperAdmin.headers).deleteMediaFiles({
      mediaFileIds: [file.id],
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
    const file = await addFile('twice.mp4')
    const client = cinemaClient(app, superAdmin.headers)

    await client.deleteMediaFiles({ mediaFileIds: [file.id] })
    const unknownId = randomUUID()
    const again = await client.deleteMediaFiles({
      mediaFileIds: [file.id, unknownId],
    })
    expect(again.deletedMediaFileIds).toEqual([file.id, unknownId])
    expect(again.failures).toEqual([])

    expect(await codeOf(client.deleteMediaFiles({ mediaFileIds: [] }))).toBe(
      Code.InvalidArgument,
    )
    expect(await codeOf(client.deleteMediaFiles({ mediaFileIds: [''] }))).toBe(
      Code.InvalidArgument,
    )
    expect(
      await codeOf(client.deleteMediaFiles({ mediaFileIds: ['not-a-uuid'] })),
    ).toBe(Code.InvalidArgument)
    expect(await deleteMediaFile(database.db, 'not-a-uuid')).toBeNull()
    expect(await getMediaFileById(database.db, 'not-a-uuid')).toBeNull()
  })

  it('deletes several files in one call and deletes a repeated ID once', async () => {
    const first = await addFile('batch-1.mp4')
    const second = await addFile('batch-2.mp4')
    const third = await addFile('batch-3.mp4')
    const client = cinemaClient(app, superAdmin.headers)

    const res = await client.deleteMediaFiles({
      mediaFileIds: [first.id, second.id, first.id, third.id],
    })

    expect(res.deletedMediaFileIds).toEqual([first.id, second.id, third.id])
    expect(res.failures).toEqual([])
    expect((await client.listMediaFiles({})).files).toHaveLength(0)
    for (const file of [first, second, third]) {
      expect(gateway.objects.has(file.objectId)).toBe(false)
    }
  })

  it('rejects more IDs than the batch limit and one bad ID without deleting anything', async () => {
    const file = await addFile('kept.mp4')
    const client = cinemaClient(app, superAdmin.headers)

    expect(
      await codeOf(
        client.deleteMediaFiles({
          mediaFileIds: Array.from({ length: DELETE_BATCH_MAX_IDS + 1 }, () =>
            randomUUID(),
          ),
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        client.deleteMediaFiles({ mediaFileIds: [file.id, 'not-a-uuid'] }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(await getMediaFileById(database.db, file.id)).not.toBeNull()
  })

  it('reports a file whose Gateway delete fails and still deletes the rest', async () => {
    const first = await addFile('partial-1.mp4')
    const failing = await addFile('partial-2.mp4')
    const third = await addFile('partial-3.mp4')
    const client = cinemaClient(app, superAdmin.headers)
    const realDelete = gateway.delete.bind(gateway)
    const deleteSpy = vi
      .spyOn(gateway, 'delete')
      .mockImplementation(async (objectId) => {
        if (objectId === failing.objectId) {
          throw new ConnectError('gateway unavailable', Code.Unavailable)
        }
        return realDelete(objectId)
      })

    try {
      const res = await client.deleteMediaFiles({
        mediaFileIds: [first.id, failing.id, third.id],
      })

      expect(res.deletedMediaFileIds).toEqual([first.id, third.id])
      expect(res.failures).toEqual([
        expect.objectContaining({
          mediaFileId: failing.id,
          message: 'gateway unavailable',
        }),
      ])
      expect(await getMediaFileById(database.db, failing.id)).not.toBeNull()
      expect(await getMediaFileById(database.db, first.id)).toBeNull()
      expect(await getMediaFileById(database.db, third.id)).toBeNull()
    } finally {
      deleteSpy.mockRestore()
    }
  })

  it('releases HLS video and audio rendition objects and cascades audio_tracks rows on delete', async () => {
    const file = await addFile('with-audio.mp4', 768n)
    const renditionId = await commitClaimed('audio-es.m4a', 64n)
    await database.db.insert(cinemaAudioTracks).values([
      { mediaFileId: file.id, streamIndex: 0, language: 'en' },
      {
        mediaFileId: file.id,
        streamIndex: 1,
        language: 'es',
        objectId: renditionId,
      },
    ])

    await cinemaClient(app, superAdmin.headers).deleteMediaFiles({
      mediaFileIds: [file.id],
    })

    expect(gateway.deleted.toSorted()).toEqual(
      [file.objectId, renditionId].toSorted(),
    )

    const [hlsVideoClaim] = await database.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, file.objectId))
    expect(hlsVideoClaim?.releasedAt).toBeInstanceOf(Date)

    const [renditionClaim] = await database.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, renditionId))
    expect(renditionClaim?.releasedAt).toBeInstanceOf(Date)

    const remainingTracks = await database.db
      .select()
      .from(cinemaAudioTracks)
      .where(eq(cinemaAudioTracks.mediaFileId, file.id))
    expect(remainingTracks).toHaveLength(0)
  })

  it('reports an unexpected error with a generic reason, not its own text', async () => {
    const file = await addFile('hidden-reason.mp4')
    const client = cinemaClient(app, superAdmin.headers)
    const deleteSpy = vi
      .spyOn(gateway, 'delete')
      .mockRejectedValueOnce(new Error('select secret from internals'))

    try {
      const res = await client.deleteMediaFiles({ mediaFileIds: [file.id] })
      expect(res.failures.map((failure) => failure.message)).toEqual([
        RPC_INTERNAL_MESSAGE,
      ])
    } finally {
      deleteSpy.mockRestore()
    }
  })

  it('keeps the media file row when Gateway deletion fails so a retry completes cleanly', async () => {
    const file = await addFile('retry-delete.mp4')
    const client = cinemaClient(app, superAdmin.headers)
    const deleteSpy = vi
      .spyOn(gateway, 'delete')
      .mockRejectedValueOnce(
        new ConnectError('gateway unavailable', Code.Unavailable),
      )

    try {
      const failed = await client.deleteMediaFiles({ mediaFileIds: [file.id] })
      expect(failed.deletedMediaFileIds).toEqual([])
      expect(failed.failures.map((failure) => failure.mediaFileId)).toEqual([
        file.id,
      ])
      expect(await getMediaFileById(database.db, file.id)).not.toBeNull()
      expect(gateway.objects.has(file.objectId)).toBe(true)

      await client.deleteMediaFiles({ mediaFileIds: [file.id] })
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
    const file = await addFile('Dune.Part.Two.2024.mp4', 4_000n)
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

    await cinemaClient(app, superAdmin.headers).deleteMediaFiles({
      mediaFileIds: [file.id],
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
    expect((await viewer.listTitles({})).items).toHaveLength(0)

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
    const replacement = await addFile('Dune.Part.Two.2024.Remux.mp4', 8_000n)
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

    const file1 = await addFile('Severance.S01E01.mp4', 1_000n)
    const file2 = await addFile('Severance.S01E02.mp4', 1_200n)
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
    await admin.deleteMediaFiles({ mediaFileIds: [file2.id] })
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
    await admin.deleteMediaFiles({ mediaFileIds: [file1.id] })
    const afterHome = await viewer.getHome({})
    expect(afterHome.heroes).toHaveLength(0)
    expect(continueWatchingOf(afterHome)).toHaveLength(1)
    expect(recentlyAddedOf(afterHome)).toHaveLength(0)
    expect((await viewer.listTitles({})).items).toHaveLength(0)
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
    const replacement = await addFile('Severance.S01E02.v2.mp4', 1_500n)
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

describe('DeleteMediaFiles against a running Gateway', () => {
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
    const { uploadTicket } = await iamClient(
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
    await gwDatabase.db.insert(iamObjectClaims).values({
      objectId: uploaded.id,
      app: 'cinema',
      bytes: BigInt(mp4.byteLength),
    })
    const [file] = await gwDatabase.db
      .insert(cinemaMediaFiles)
      .values({ filename: 'gateway-delete.mp4' })
      .returning()
    const mediaFileId = file!.id
    await createVideoVariant(gwDatabase.db, mediaFileId, uploaded.id)

    expect(await gwCtx.gateway.stat(uploaded.id)).not.toBeNull()
    const { ticket: readTicket } = await signObjectReadTicket(
      gwCtx,
      uploaded.id,
    )
    const streamUrl = sdk.streamUrl(uploaded.id, readTicket)
    const beforeStream = await fetch(streamUrl)
    expect(beforeStream.status).toBe(200)
    expect(new Uint8Array(await beforeStream.arrayBuffer())).toEqual(mp4)

    await cinema.deleteMediaFiles({ mediaFileIds: [mediaFileId] })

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
    const again = await cinema.deleteMediaFiles({ mediaFileIds: [mediaFileId] })
    expect(again.deletedMediaFileIds).toEqual([mediaFileId])
  })
})
