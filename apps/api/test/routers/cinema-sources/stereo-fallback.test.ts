import { randomUUID } from 'node:crypto'
import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { LumaVaultClient, Namespace } from '@lumavault/sdk'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { generateApiKey } from '#/auth/api-keys.js'
import {
  API_KEY_HEADER,
  READ_TICKET_TTL_SECONDS,
  SUPER_ADMIN_ROLE,
} from '#/auth/constants.js'
import { verifyTicket } from '#/auth/tickets.js'
import { linkMediaFileToTarget } from '#/data/cinema/media-file/update-media-file.js'
import { createApiKey } from '#/data/iam/api-key/create-api-key.js'
import { setSharedLibraryCapBytes } from '#/data/iam/shared-library-cap/update-shared-library-cap.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaAudioTracks,
  cinemaMediaFiles,
  cinemaMovies,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { API_KEY_KIND_DOWNLOADER } from '#/iam/constants.js'
import { createStorageGateway } from '#/lib/storage-gateway.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import {
  appDataHooks,
  loadModules,
  type ModuleContext,
} from '#/server/modules.js'
import { removeMediaFile } from '#/services/cinema-library/index.js'
import { getCinemaLibraryStorage } from '#/services/quotas/index.js'
import { evictColdFiles } from '#/workers/cinema-sources-eviction/index.js'
import { newApiKeyRow } from '#test/support/api-keys.js'
import { addMovie, claimObject } from '#test/support/cinema-objects.js'
import {
  createTestContext,
  signUp,
  TEST_ENV,
  type TestUser,
} from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { aacFmp4, eac3Fmp4 } from '#test/support/fmp4.js'
import { startTestGateway, type TestGateway } from '#test/support/gateway.js'
import { TEST_MANIFEST_HASH } from '#test/support/rpc.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const HOUR_MS = 60 * 60 * 1000

let database: TestDatabase
let gw: TestGateway
let ctx: ModuleContext
let app: Hono
let viewer: TestUser
// Signed in with a Downloader key, as the real downloader is.
let downloader: Client<typeof CinemaSourcesService>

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

type NewTrack = Partial<typeof cinemaAudioTracks.$inferInsert>

/** Adds a movie's file with one stored 5.1 track per entry, each changed by the given fields. */
async function addFile(
  tmdbId: number,
  addedHoursAgo: number,
  tracks: NewTrack[] = [{}],
) {
  const movie = await addMovie(database, tmdbId)
  const [file] = await ctx.db
    .insert(cinemaMediaFiles)
    .values({
      filename: `${tmdbId}.mkv`,
      movieId: movie.id,
      addedAt: new Date(Date.now() - addedHoursAgo * HOUR_MS),
    })
    .returning()
  const rows = []
  for (const [streamIndex, track] of tracks.entries()) {
    const [row] = await ctx.db
      .insert(cinemaAudioTracks)
      .values({
        mediaFileId: file!.id,
        streamIndex,
        codec: 'eac3',
        channels: 6,
        objectId: await claimObject(database, 300n),
        ...track,
      })
      .returning()
    rows.push(row!)
  }
  return { movie, file: file!, tracks: rows }
}

async function claimedIds(): Promise<string[]> {
  const { tracks } = await downloader.claimStereoFallback({})
  return tracks.map((t) => t.audioTrackId)
}

async function trackRow(id: string) {
  const [row] = await ctx.db
    .select()
    .from(cinemaAudioTracks)
    .where(eq(cinemaAudioTracks.id, id))
  return row
}

async function claimRow(objectId: string) {
  const [row] = await ctx.db
    .select()
    .from(iamObjectClaims)
    .where(eq(iamObjectClaims.objectId, objectId))
  return row
}

/** Uploads bytes with a ticket for the track's fallback, as the downloader does. */
async function upload(
  audioTrackId: string,
  bytes = aacFmp4().bytes,
): Promise<string> {
  const sdk = new LumaVaultClient({ baseUrl: gw.baseUrl })
  const prepared = await sdk.prepareUpload(bytes)
  const { uploadTicket } = await downloader.prepareStereoFallbackUpload({
    audioTrackId,
    sizeBytes: BigInt(bytes.byteLength),
    manifestHash: prepared.manifestHash,
  })
  const stored = await sdk.upload(prepared, {
    namespace: Namespace.CINEMA,
    filename: 'stereo.mp4',
    mimeType: 'audio/mp4',
    ticket: uploadTicket,
  })
  return stored.id
}

beforeAll(async () => {
  ;[database, gw] = await Promise.all([
    createTestDatabase(),
    startTestGateway(),
  ])
  const modules = await loadModules()
  ctx = createTestContext(database, {
    env: { LUMAVAULT_GATEWAY_URL: gw.baseUrl },
    apps: appDataHooks(modules),
    gateway: createStorageGateway({
      baseUrl: gw.baseUrl,
      serviceKey: TEST_ENV.LUMAVAULT_SERVICE_KEY,
    }),
  })
  app = createApp(ctx, modules)

  const admin = await signUp(ctx, 'downloader@example.com')
  await ctx.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, admin.id))
  const { key, shortId, keyHash } = generateApiKey()
  await createApiKey(
    ctx.db,
    newApiKeyRow(admin.id, { keyHash, shortId, kind: API_KEY_KIND_DOWNLOADER }),
  )
  downloader = sourcesClient(new Headers({ [API_KEY_HEADER]: key }))
  viewer = await signUp(ctx, 'viewer@example.com')
}, 120_000)

afterAll(async () => {
  gw?.stop()
  await database?.drop()
})

beforeEach(async () => {
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(iamObjectClaims)
  await setSharedLibraryCapBytes(ctx.db, 'cinema', null)
})

describe('ClaimStereoFallback', () => {
  it('hands out the newest file with waiting tracks, until each has a fallback or a mark', async () => {
    const old = await addFile(1, 48)
    const recent = await addFile(2, 1, [
      {},
      { isDefault: true },
      // Stereo tracks and tracks that were never stored apart from their file never wait.
      { channels: 2 },
      { objectId: null },
    ])
    const [second, main] = recent.tracks
    expect(await claimedIds()).toEqual([main!.id, second!.id])

    await downloader.addStereoFallback({
      audioTrackId: main!.id,
      objectId: await upload(main!.id),
    })
    expect(await claimedIds()).toEqual([second!.id])

    await downloader.skipStereoFallback({
      audioTrackId: second!.id,
      error: 'ffmpeg exited 1',
    })
    expect(await claimedIds()).toEqual([old.tracks[0]!.id])

    await downloader.skipStereoFallback({ audioTrackId: old.tracks[0]!.id })
    expect(await claimedIds()).toEqual([])
  })

  it('links the track as stored, not its AAC fallback, for 6 hours', async () => {
    const bytes = eac3Fmp4().bytes
    const stored = await ctx.gateway.upload({
      bytes,
      namespace: Namespace.CINEMA,
      filename: 'track.mp4',
      mimeType: 'audio/mp4',
    })
    await ctx.db
      .insert(iamObjectClaims)
      .values({ objectId: stored.id, app: 'cinema', bytes: stored.sizeBytes })
    await addFile(1, 1, [
      {
        objectId: stored.id,
        aacFallbackObjectId: await claimObject(database, 100n),
      },
    ])

    const { tracks } = await downloader.claimStereoFallback({})
    expect(tracks).toHaveLength(1)
    const { objectId, readTicket } = tracks[0]!
    expect(objectId).toBe(stored.id)
    const res = await fetch(`${gw.baseUrl}/v1/stream/${objectId}`, {
      headers: { authorization: `Bearer ${readTicket}` },
    })
    expect(res.status).toBe(200)
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes)
    const { exp } = verifyTicket(ctx.config.ticketSecret, readTicket)
    const left = exp - Date.now() / 1000
    expect(left).toBeGreaterThan(READ_TICKET_TTL_SECONDS - 60)
    expect(left).toBeLessThanOrEqual(READ_TICKET_TTL_SECONDS)
  })
})

describe('PrepareStereoFallbackUpload', () => {
  const prepare = (audioTrackId: string, sizeBytes = 10n) =>
    codeOf(
      downloader.prepareStereoFallbackUpload({
        audioTrackId,
        sizeBytes,
        manifestHash: TEST_MANIFEST_HASH,
      }),
    )

  it('refuses a fallback that would start eviction, and nothing is evicted', async () => {
    const { file, tracks } = await addFile(1, 1)
    const id = tracks[0]!.id
    // 300 of 1000 bytes are used and eviction starts past 900, so 600 more still fit.
    await setSharedLibraryCapBytes(ctx.db, 'cinema', 1000n)
    expect((await getCinemaLibraryStorage(ctx)).usedBytes).toBe(300n)
    expect(await prepare(id, 601n)).toBe(Code.ResourceExhausted)
    expect(await prepare(id, 600n)).toBe('ok')

    expect((await evictColdFiles(ctx)).evicted).toBe(0)
    expect(
      await ctx.db
        .select()
        .from(cinemaMediaFiles)
        .where(eq(cinemaMediaFiles.id, file.id)),
    ).toHaveLength(1)
    // The track still waits, so it is tried again once there is room.
    expect(await claimedIds()).toEqual([id])
  })

  it('refuses a track that does not wait, is gone or is not named', async () => {
    const { tracks } = await addFile(1, 1, [
      { channels: 2 },
      { stereoFallbackFailed: true },
      { stereoFallbackObjectId: await claimObject(database, 25n) },
    ])
    for (const { id } of tracks) {
      expect(await prepare(id)).toBe(Code.FailedPrecondition)
    }
    expect(await prepare(randomUUID())).toBe(Code.FailedPrecondition)
    expect(await prepare('')).toBe(Code.InvalidArgument)
  })
})

describe('AddStereoFallback', () => {
  const add = (audioTrackId: string, objectId: string) =>
    codeOf(downloader.addStereoFallback({ audioTrackId, objectId }))

  it('attaches and claims the upload, and a repeat succeeds', async () => {
    const { tracks } = await addFile(1, 1)
    const id = tracks[0]!.id
    const objectId = await upload(id)
    // A retry can race the first call as well as follow it.
    expect(await Promise.all([add(id, objectId), add(id, objectId)])).toEqual([
      'ok',
      'ok',
    ])
    expect(await add(id, objectId)).toBe('ok')
    expect((await trackRow(id))?.stereoFallbackObjectId).toBe(objectId)
    expect(await claimRow(objectId)).toMatchObject({
      app: 'cinema',
      householdId: null,
      bytes: BigInt(aacFmp4().bytes.byteLength),
    })
  })

  it('refuses a track that has one or is marked, and deletes the upload', async () => {
    const { tracks } = await addFile(1, 1, [{}, {}])
    const [first, second] = tracks
    const kept = await upload(first!.id)
    const late = await upload(first!.id)
    expect(await add(first!.id, kept)).toBe('ok')
    expect(await add(first!.id, late)).toBe(Code.FailedPrecondition)
    expect((await trackRow(first!.id))?.stereoFallbackObjectId).toBe(kept)
    expect(await ctx.gateway.stat(kept)).not.toBeNull()

    const marked = await upload(second!.id)
    await downloader.skipStereoFallback({ audioTrackId: second!.id })
    expect(await add(second!.id, marked)).toBe(Code.FailedPrecondition)
    for (const objectId of [late, marked]) {
      expect(await ctx.gateway.stat(objectId)).toBeNull()
      expect(await claimRow(objectId)).toBeUndefined()
    }
  })

  it('refuses a removed or replaced file and deletes the upload', async () => {
    const removed = await addFile(1, 1)
    const replaced = await addFile(2, 1)
    const removedUpload = await upload(removed.tracks[0]!.id)
    const replacedUpload = await upload(replaced.tracks[0]!.id)

    expect(await removeMediaFile(ctx, removed.file.id)).toBe(true)
    const [better] = await ctx.db
      .insert(cinemaMediaFiles)
      .values({ filename: 'better.mkv' })
      .returning()
    const linked = await ctx.db.transaction((tx) =>
      linkMediaFileToTarget(tx, {
        mediaFileId: better!.id,
        target: { kind: 'movie', movieId: replaced.movie.id },
        replaceExisting: true,
      }),
    )
    expect(linked).toMatchObject({ replacedFileId: replaced.file.id })

    for (const [file, objectId] of [
      [removed, removedUpload],
      [replaced, replacedUpload],
    ] as const) {
      expect(await add(file.tracks[0]!.id, objectId)).toBe(
        Code.FailedPrecondition,
      )
      expect(await ctx.gateway.stat(objectId)).toBeNull()
      expect(await claimRow(objectId)).toBeUndefined()
    }
  })

  it('refuses anything but two-channel AAC and deletes the upload', async () => {
    const { tracks } = await addFile(1, 1)
    const id = tracks[0]!.id
    for (const bytes of [
      aacFmp4(undefined, 6).bytes,
      eac3Fmp4().bytes,
      new Uint8Array(64).fill(7),
    ]) {
      const objectId = await upload(id, bytes)
      expect(await add(id, objectId)).toBe(Code.InvalidArgument)
      expect(await ctx.gateway.stat(objectId)).toBeNull()
    }
    expect(await claimedIds()).toEqual([id])
  })

  it('reports an object the storage does not have', async () => {
    const { tracks } = await addFile(1, 1)
    expect(await add(tracks[0]!.id, 'obj-missing')).toBe(Code.NotFound)
  })
})

describe('SkipStereoFallback', () => {
  it('does nothing for a track that is gone, has a fallback or is stereo', async () => {
    const fallback = await claimObject(database, 25n)
    const { tracks } = await addFile(1, 1, [
      { stereoFallbackObjectId: fallback },
      { channels: 2 },
    ])
    for (const id of [...tracks.map((t) => t.id), randomUUID()]) {
      expect(
        await codeOf(downloader.skipStereoFallback({ audioTrackId: id })),
      ).toBe('ok')
    }
    for (const { id, stereoFallbackObjectId } of tracks) {
      expect(await trackRow(id)).toMatchObject({
        stereoFallbackObjectId,
        stereoFallbackFailed: false,
      })
    }
  })
})

describe('access', () => {
  it('gives a viewer PermissionDenied on every call', async () => {
    const { tracks } = await addFile(1, 1)
    const audioTrackId = tracks[0]!.id
    const client = sourcesClient(viewer.headers)
    const calls: (() => Promise<unknown>)[] = [
      () => client.claimStereoFallback({}),
      () =>
        client.prepareStereoFallbackUpload({
          audioTrackId,
          sizeBytes: 10n,
          manifestHash: TEST_MANIFEST_HASH,
        }),
      () => client.addStereoFallback({ audioTrackId, objectId: 'obj' }),
      () => client.skipStereoFallback({ audioTrackId }),
    ]
    for (const call of calls) {
      expect(await codeOf(call())).toBe(Code.PermissionDenied)
    }
    expect(await trackRow(audioTrackId)).toMatchObject({
      stereoFallbackObjectId: null,
      stereoFallbackFailed: false,
    })
  })
})
