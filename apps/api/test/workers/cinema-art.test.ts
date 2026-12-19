import { createHash, randomUUID } from 'node:crypto'
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { createClient, type Client } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { HOUSEHOLD_OWNER_ROLE } from '#/auth/constants.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import { updateEpisodeArt } from '#/data/cinema/episode/update-episode.js'
import { upsertEpisode } from '#/data/cinema/episode/upsert-episode.js'
import { updateMovieArt } from '#/data/cinema/movie/update-movie.js'
import { upsertMovie } from '#/data/cinema/movie/upsert-movie.js'
import { updateSeriesArt } from '#/data/cinema/series/update-series.js'
import { upsertSeries } from '#/data/cinema/series/upsert-series.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaPeople } from '#/db/schemas/cinema/discovery.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import {
  createStorageGateway,
  type StorageGateway,
  type StoredObject,
  type UploadObjectInput,
} from '#/lib/storage-gateway.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { APP_NAMESPACE } from '#/services/quotas/index.js'
import {
  ArtFetchError,
  buildTmdbImageUrl,
  copyPendingCinemaArt,
  createCinemaArtWorker,
} from '#/workers/cinema-art/index.js'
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
import { startTestGateway, type TestGateway } from '#test/support/gateway.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

// Valid 1x1 PNG and distinct JPEG/WebP test payloads so bytes and MIME types are verifiable.
const SAMPLE_PNG_A = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06,
  0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44,
  0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d,
  0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42,
  0x60, 0x82,
])
const SAMPLE_PNG_B = Uint8Array.from([...SAMPLE_PNG_A, 0x01, 0x02])
const SAMPLE_JPEG_A = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff,
  0xd9,
])
const SAMPLE_JPEG_B = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x02, 0xff,
  0xd9,
])
const SAMPLE_WEBP = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x14, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56,
  0x50, 0x38, 0x20, 0x08, 0x00, 0x00, 0x00,
])

interface RecordedImageRequest {
  method: string
  path: string
  search: string
  authorization: string | undefined
}

type FakeImageHandler = (
  req: RecordedImageRequest,
  res: ServerResponse,
) => void | Promise<void>

class FakeGateway implements StorageGateway {
  objects = new Map<string, StoredObject>()
  blobs = new Map<string, Uint8Array>()
  deleted: string[] = []

  async stat(objectId: string): Promise<StoredObject | null> {
    return this.objects.get(objectId) ?? null
  }
  async readHead(objectId: string): Promise<Uint8Array | null> {
    return this.objects.has(objectId) ? new Uint8Array(0) : null
  }
  async upload(input: UploadObjectInput): Promise<StoredObject> {
    const id = `obj-${randomUUID()}`
    const stored: StoredObject = {
      id,
      namespace: input.namespace,
      sizeBytes: BigInt(input.bytes.byteLength),
      sha256Digest: createHash('sha256').update(input.bytes).digest('hex'),
      mimeType: input.mimeType,
      filename: input.filename,
      createdAt: new Date(),
    }
    this.objects.set(id, stored)
    this.blobs.set(id, new Uint8Array(input.bytes))
    return stored
  }
  async delete(objectId: string): Promise<void> {
    this.deleted.push(objectId)
    this.objects.delete(objectId)
    this.blobs.delete(objectId)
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
  async getDiskUsage(): Promise<never> {
    throw new Error('not used')
  }
}

function sendImage(
  res: ServerResponse,
  bytes: Uint8Array,
  contentType: string,
): void {
  res.writeHead(200, {
    'content-type': contentType,
    'content-length': String(bytes.byteLength),
  })
  res.end(Buffer.from(bytes))
}

function cinemaClient(
  app: Hono,
  headers?: Headers,
): Client<typeof CinemaService> {
  return createClient(
    CinemaService,
    createConnectTransport({
      baseUrl: `http://api.test${RPC_PREFIX}`,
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

async function startFakeImageServer(
  getHandler: () => FakeImageHandler,
): Promise<{
  server: Server
  imageBaseUrl: string
  requests: RecordedImageRequest[]
  close: () => Promise<void>
}> {
  const requests: RecordedImageRequest[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const recorded: RecordedImageRequest = {
      method: req.method ?? 'GET',
      path: url.pathname,
      search: url.search,
      authorization: req.headers.authorization,
    }
    requests.push(recorded)
    Promise.resolve(getHandler()(recorded, res)).catch((err: unknown) => {
      res.writeHead(500)
      res.end(String(err))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  return {
    server,
    imageBaseUrl: `http://127.0.0.1:${address.port}/t/p`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  }
}

describe('buildTmdbImageUrl', () => {
  it('builds same-origin URLs for valid relative paths and rejects unsafe paths', () => {
    expect(
      buildTmdbImageUrl('https://image.tmdb.org/t/p/', 'original', '/abc.jpg')
        .href,
    ).toBe('https://image.tmdb.org/t/p/original/abc.jpg')

    for (const badPath of [
      '',
      'abc.jpg',
      '//evil.example/a.jpg',
      'https://evil.example/a.jpg',
      '/../etc/passwd',
      '/poster.jpg?api_key=leak',
      '/poster.jpg#frag',
      '/has space.jpg',
      '/back\\slash.jpg',
    ]) {
      expect(() =>
        buildTmdbImageUrl('https://image.tmdb.org/t/p', 'original', badPath),
      ).toThrow(ArtFetchError)
    }
  })
})

describe('cinema-art module registration', () => {
  it('registers the cinema-art module once in loadModules', async () => {
    const names = (await loadModules()).map((m) => m.name)
    expect(names.filter((name) => name === 'cinema-art')).toEqual([
      'cinema-art',
    ])
  })
})

describe('cinema-art worker with fake Gateway', () => {
  let database: TestDatabase
  let gateway: FakeGateway
  let ctx: ModuleContext
  let imageServer: Awaited<ReturnType<typeof startFakeImageServer>>
  let imageHandler: FakeImageHandler
  let nextTmdbId = 2000

  function uniqueTmdbId(): number {
    nextTmdbId += 1
    return nextTmdbId
  }

  function defaultImageHandler(
    req: RecordedImageRequest,
    res: ServerResponse,
  ): void {
    const map: Record<string, { bytes: Uint8Array; type: string }> = {
      '/poster-a.jpg': {
        bytes: SAMPLE_JPEG_A,
        type: 'image/jpeg',
      },
      '/poster-b.png': {
        bytes: SAMPLE_PNG_A,
        type: 'image/png',
      },
      '/backdrop-a.jpg': {
        bytes: SAMPLE_JPEG_B,
        type: 'image/jpeg',
      },
      '/still-a.webp': {
        bytes: SAMPLE_WEBP,
        type: 'image/webp',
      },
      '/still-b.png': {
        bytes: SAMPLE_PNG_B,
        type: 'image/png',
      },
      '/photo-a.jpg': {
        bytes: SAMPLE_JPEG_A,
        type: 'image/jpeg',
      },
      '/photo-b.png': {
        bytes: SAMPLE_PNG_A,
        type: 'image/png',
      },
    }
    // Served at any size tier, since tests reuse one file for different art slots.
    const found = map[req.path.slice(req.path.lastIndexOf('/'))]
    if (found) {
      sendImage(res, found.bytes, found.type)
      return
    }
    res.writeHead(404)
    res.end('not found')
  }

  beforeAll(async () => {
    imageHandler = defaultImageHandler
    imageServer = await startFakeImageServer(() => imageHandler)
    database = await createTestDatabase()
    await pushAllSchemas(database)
    gateway = new FakeGateway()
    ctx = createTestContext(database, { gateway })
  })

  beforeEach(async () => {
    await database.db.delete(cinemaMediaFiles)
    await database.db.delete(cinemaEpisodes)
    await database.db.delete(cinemaSeries)
    await database.db.delete(cinemaMovies)
    await database.db.delete(cinemaPeople)
    await database.db.delete(iamObjectClaims)
    gateway.objects.clear()
    gateway.blobs.clear()
    gateway.deleted = []
    imageServer.requests.length = 0
    imageHandler = defaultImageHandler
  })

  afterAll(async () => {
    await database?.drop()
    await imageServer?.close()
  })

  it('skips a failing slot until its next try is due and gives up on a path that keeps returning 404', async () => {
    const [movie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Gone',
        posterPath: '/dead.jpg',
        backdropPath: '/backdrop-a.jpg',
      })
      .returning()
    let clock = Date.UTC(2026, 0, 1)
    const sweep = () =>
      copyPendingCinemaArt(ctx, {
        imageBaseUrl: imageServer.imageBaseUrl,
        now: () => clock,
        onError: () => {},
      })
    const posterRetry = async () => {
      const [row] = await database.db
        .select()
        .from(cinemaMovies)
        .where(eq(cinemaMovies.id, movie!.id))
      return {
        failures: row!.posterFailures,
        nextTryAt: row!.posterNextTryAt,
        gaveUpPath: row!.posterGaveUpPath,
      }
    }
    const deadRequests = () =>
      imageServer.requests.filter((r) => r.path === '/t/p/w500/dead.jpg').length

    // The poster 404s while the backdrop on the same row is still copied.
    expect(await sweep()).toMatchObject({ copied: 2, failed: 1, gaveUp: 0 })
    const first = await posterRetry()
    expect(first.failures).toBe(1)
    const waitMs = first.nextTryAt!.getTime() - clock
    expect(waitMs).toBeGreaterThanOrEqual(48_000)
    expect(waitMs).toBeLessThanOrEqual(72_000)

    // Thirty seconds later the poster is not due, so it is not fetched.
    clock += 30_000
    expect(await sweep()).toMatchObject({ copied: 0, failed: 0 })
    expect(deadRequests()).toBe(1)

    // Each later due sweep fails again, until the fifth 404 gives the path up.
    for (const failures of [2, 3, 4]) {
      clock += 7 * 60 * 60_000
      expect(await sweep()).toMatchObject({ failed: 1, gaveUp: 0 })
      expect((await posterRetry()).failures).toBe(failures)
    }
    clock += 7 * 60 * 60_000
    expect(await sweep()).toMatchObject({ failed: 1, gaveUp: 1 })
    expect(await posterRetry()).toEqual({
      failures: 0,
      nextTryAt: null,
      gaveUpPath: '/dead.jpg',
    })
    expect(deadRequests()).toBe(5)

    clock += 7 * 60 * 60_000
    expect(await sweep()).toMatchObject({ copied: 0, failed: 0 })
    expect(deadRequests()).toBe(5)

    // A new TMDB path is tried at once, and a copy clears the backoff state.
    await database.db
      .update(cinemaMovies)
      .set({ posterPath: '/poster-a.jpg' })
      .where(eq(cinemaMovies.id, movie!.id))
    expect(await sweep()).toMatchObject({ copied: 1, failed: 0 })
    expect(await posterRetry()).toEqual({
      failures: 0,
      nextTryAt: null,
      gaveUpPath: null,
    })
  })

  it('keeps backing off a slot that fails with something other than 404', async () => {
    const [movie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Flaky',
        posterPath: '/poster-a.jpg',
      })
      .returning()
    imageHandler = (_req, res) => {
      res.writeHead(503)
      res.end('unavailable')
    }
    let clock = Date.UTC(2026, 0, 1)
    for (let i = 0; i < 6; i += 1) {
      await copyPendingCinemaArt(ctx, {
        imageBaseUrl: imageServer.imageBaseUrl,
        now: () => clock,
        onError: () => {},
      })
      clock += 7 * 60 * 60_000
    }
    const [row] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.id, movie!.id))
    expect(row).toMatchObject({ posterFailures: 6, posterGaveUpPath: null })
    expect(row!.posterNextTryAt).not.toBeNull()
  })

  it('copies a person photo at the medium portrait size, replaces it on a new path, and clears it when the path is removed', async () => {
    const [person] = await database.db
      .insert(cinemaPeople)
      .values({
        tmdbId: uniqueTmdbId(),
        name: 'Ada Actor',
        photoPath: '/photo-a.jpg',
      })
      .returning()
    const sweep = () =>
      copyPendingCinemaArt(ctx, { imageBaseUrl: imageServer.imageBaseUrl })
    const readPerson = async () => {
      const [row] = await database.db
        .select()
        .from(cinemaPeople)
        .where(eq(cinemaPeople.id, person!.id))
      return row!
    }

    expect(await sweep()).toMatchObject({ copied: 1, failed: 0 })
    expect(imageServer.requests.map((r) => r.path)).toEqual([
      '/t/p/w185/photo-a.jpg',
    ])
    const copied = await readPerson()
    expect(copied.photoSyncedPath).toBe('/photo-a.jpg')
    expect(gateway.blobs.get(copied.photoObjectId!)).toEqual(SAMPLE_JPEG_A)

    // A synced photo is left alone.
    expect(await sweep()).toMatchObject({ copied: 0, replaced: 0, cleared: 0 })

    await database.db
      .update(cinemaPeople)
      .set({ photoPath: '/photo-b.png' })
      .where(eq(cinemaPeople.id, person!.id))
    expect(await sweep()).toMatchObject({ replaced: 1 })
    const replaced = await readPerson()
    expect(replaced.photoSyncedPath).toBe('/photo-b.png')
    expect(gateway.blobs.get(replaced.photoObjectId!)).toEqual(SAMPLE_PNG_A)
    expect(gateway.deleted).toEqual([copied.photoObjectId])

    await database.db
      .update(cinemaPeople)
      .set({ photoPath: null })
      .where(eq(cinemaPeople.id, person!.id))
    expect(await sweep()).toMatchObject({ cleared: 1 })
    expect(await readPerson()).toMatchObject({
      photoObjectId: null,
      photoSyncedPath: null,
    })
    expect(gateway.deleted).toEqual([
      copied.photoObjectId,
      replaced.photoObjectId,
    ])
    expect(gateway.objects.size).toBe(0)
  })

  it('gives up on a person photo that keeps returning 404 until TMDB reports a new path', async () => {
    const [person] = await database.db
      .insert(cinemaPeople)
      .values({
        tmdbId: uniqueTmdbId(),
        name: 'Gone Actor',
        photoPath: '/dead.jpg',
      })
      .returning()
    let clock = Date.UTC(2026, 0, 1)
    const sweep = () =>
      copyPendingCinemaArt(ctx, {
        imageBaseUrl: imageServer.imageBaseUrl,
        now: () => clock,
        onError: () => {},
      })
    const photoRetry = async () => {
      const [row] = await database.db
        .select()
        .from(cinemaPeople)
        .where(eq(cinemaPeople.id, person!.id))
      return {
        failures: row!.photoFailures,
        nextTryAt: row!.photoNextTryAt,
        gaveUpPath: row!.photoGaveUpPath,
      }
    }

    for (const failures of [1, 2, 3, 4]) {
      expect(await sweep()).toMatchObject({ failed: 1, gaveUp: 0 })
      expect((await photoRetry()).failures).toBe(failures)
      clock += 7 * 60 * 60_000
    }
    expect(await sweep()).toMatchObject({ failed: 1, gaveUp: 1 })
    expect(await photoRetry()).toEqual({
      failures: 0,
      nextTryAt: null,
      gaveUpPath: '/dead.jpg',
    })
    clock += 7 * 60 * 60_000
    expect(await sweep()).toMatchObject({ copied: 0, failed: 0 })
    expect(
      imageServer.requests.filter((r) => r.path === '/t/p/w185/dead.jpg'),
    ).toHaveLength(5)

    await database.db
      .update(cinemaPeople)
      .set({ photoPath: '/photo-a.jpg' })
      .where(eq(cinemaPeople.id, person!.id))
    expect(await sweep()).toMatchObject({ copied: 1, failed: 0 })
    expect(await photoRetry()).toEqual({
      failures: 0,
      nextTryAt: null,
      gaveUpPath: null,
    })
  })

  it('retries failed fetches on later sweeps and stops early on 429 rate limits', async () => {
    const [movieA] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Dune',
        posterPath: '/poster-a.jpg',
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 1)),
      })
      .returning()
    const [movieB] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Arrival',
        posterPath: '/poster-b.png',
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 2)),
      })
      .returning()

    const errors: unknown[] = []
    let clock = Date.now()
    const worker = createCinemaArtWorker(ctx, {
      imageBaseUrl: imageServer.imageBaseUrl,
      maxRetries: 1,
      initialBackoffMs: 1,
      sleep: async () => {},
      now: () => clock,
      onError: (err) => errors.push(err),
    })

    // First sweep: TMDB image CDN returns 503.
    imageHandler = (_req, res) => {
      res.writeHead(503)
      res.end('unavailable')
    }
    const downSummary = await worker.runOnce()
    expect(downSummary).toEqual({
      copied: 0,
      replaced: 0,
      cleared: 0,
      failed: 2,
      gaveUp: 0,
      stoppedByRateLimit: false,
    })
    expect(errors).toHaveLength(2)
    expect(errors[0]).toBeInstanceOf(ArtFetchError)
    expect((errors[0] as ArtFetchError).reason).toBe('unavailable')

    // Second sweep, once the first failure's backoff ran out: TMDB returns 429; worker stops
    // the sweep immediately instead of hammering.
    clock += 2 * 60_000
    imageServer.requests.length = 0
    imageHandler = (_req, res) => {
      res.writeHead(429, { 'retry-after': '0' })
      res.end('rate limited')
    }
    const rateSummary = await worker.runOnce()
    expect(rateSummary).toEqual({
      copied: 0,
      replaced: 0,
      cleared: 0,
      failed: 1,
      gaveUp: 0,
      stoppedByRateLimit: true,
    })
    // Only movieA was requested (1 initial attempt + 1 retry), not movieB.
    expect(
      imageServer.requests.every((r) => r.path === '/t/p/w500/poster-a.jpg'),
    ).toBe(true)

    // Third sweep: TMDB recovers and both movies get copied.
    imageServer.requests.length = 0
    imageHandler = defaultImageHandler
    const recovered = await worker.runOnce()
    expect(recovered).toEqual({
      copied: 2,
      replaced: 0,
      cleared: 0,
      failed: 0,
      gaveUp: 0,
      stoppedByRateLimit: false,
    })

    const [afterA] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.id, movieA!.id))
    const [afterB] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.id, movieB!.id))
    expect(afterA?.posterObjectId).toBeTruthy()
    expect(afterA?.posterSyncedPath).toBe('/poster-a.jpg')
    expect(afterB?.posterObjectId).toBeTruthy()
    expect(afterB?.posterSyncedPath).toBe('/poster-b.png')
  })

  it('rejects non-image content types, SVG, empty bodies, and unsafe paths without blocking other titles', async () => {
    const [badMovie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Bad Content',
        posterPath: '/html-page.jpg',
        backdropPath: '/svg-image.svg',
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 1)),
      })
      .returning()
    const [unsafeMovie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Unsafe Path',
        posterPath: '//evil.example/p.jpg',
        backdropPath: '/empty-body.jpg',
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 2)),
      })
      .returning()
    const [goodMovie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Good Movie',
        posterPath: '/poster-a.jpg',
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 3)),
      })
      .returning()

    imageHandler = (req, res) => {
      if (req.path === '/t/p/w500/html-page.jpg') {
        res.writeHead(200, { 'content-type': 'text/html' })
        res.end('<html>error</html>')
        return
      }
      if (req.path === '/t/p/w1280/svg-image.svg') {
        res.writeHead(200, { 'content-type': 'image/svg+xml' })
        res.end('<svg></svg>')
        return
      }
      if (req.path === '/t/p/w1280/empty-body.jpg') {
        res.writeHead(200, { 'content-type': 'image/jpeg' })
        res.end()
        return
      }
      defaultImageHandler(req, res)
    }

    // The two full-size backdrop copies 404 here, which still counts as a failed slot.
    const errors: unknown[] = []
    // batchSize: 1 also verifies keyset pagination advances past failing rows.
    const summary = await copyPendingCinemaArt(ctx, {
      imageBaseUrl: imageServer.imageBaseUrl,
      batchSize: 1,
      onError: (err) => errors.push(err),
    })
    expect(summary).toEqual({
      copied: 1,
      replaced: 0,
      cleared: 0,
      failed: 6,
      gaveUp: 0,
      stoppedByRateLimit: false,
    })
    expect(errors).toHaveLength(6)

    const [afterBad] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.id, badMovie!.id))
    const [afterUnsafe] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.id, unsafeMovie!.id))
    const [afterGood] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.id, goodMovie!.id))

    expect(afterBad?.posterObjectId).toBeNull()
    expect(afterBad?.backdropObjectId).toBeNull()
    expect(afterUnsafe?.posterObjectId).toBeNull()
    expect(afterUnsafe?.backdropObjectId).toBeNull()
    expect(afterGood?.posterObjectId).toBeTruthy()
    expect(gateway.objects.size).toBe(1)
  })

  it('re-copies art whose existing claim was released', async () => {
    const releasedId = `obj-${randomUUID()}`
    await database.db.insert(iamObjectClaims).values({
      objectId: releasedId,
      householdId: null,
      app: 'cinema',
      bytes: 100n,
      releasedAt: new Date(),
    })
    const [movie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Healed Movie',
        posterPath: '/poster-a.jpg',
        posterSyncedPath: '/poster-a.jpg',
        posterObjectId: releasedId,
      })
      .returning()

    const summary = await copyPendingCinemaArt(ctx, {
      imageBaseUrl: imageServer.imageBaseUrl,
    })
    expect(summary).toEqual({
      copied: 0,
      replaced: 1,
      cleared: 0,
      failed: 0,
      gaveUp: 0,
      stoppedByRateLimit: false,
    })

    const [after] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.id, movie!.id))
    expect(after?.posterObjectId).toBeTruthy()
    expect(after?.posterObjectId).not.toBe(releasedId)
    expect(gateway.deleted).toContain(releasedId)
  })

  it('copies each backdrop at two sizes from the same TMDB path', async () => {
    const [movie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Two Sizes',
        backdropPath: '/backdrop-a.jpg',
      })
      .returning()

    const summary = await copyPendingCinemaArt(ctx, {
      imageBaseUrl: imageServer.imageBaseUrl,
    })
    expect(summary).toMatchObject({ copied: 2, failed: 0 })
    expect(imageServer.requests.map((r) => r.path)).toEqual([
      '/t/p/w1280/backdrop-a.jpg',
      '/t/p/original/backdrop-a.jpg',
    ])

    const [after] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.id, movie!.id))
    expect(after?.backdropSyncedPath).toBe('/backdrop-a.jpg')
    expect(after?.backdropFullSyncedPath).toBe('/backdrop-a.jpg')
    expect(after?.backdropFullObjectId).toBeTruthy()
    expect(after?.backdropFullObjectId).not.toBe(after?.backdropObjectId)
  })

  it('gives up at once on an original backdrop too large to store, keeping the smaller copy', async () => {
    const [movie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Huge Original',
        backdropPath: '/backdrop-a.jpg',
      })
      .returning()
    imageHandler = (req, res) => {
      if (req.path.startsWith('/t/p/original/')) {
        sendImage(res, new Uint8Array(64).fill(0xab), 'image/jpeg')
        return
      }
      defaultImageHandler(req, res)
    }

    const summary = await copyPendingCinemaArt(ctx, {
      imageBaseUrl: imageServer.imageBaseUrl,
      maxBytes: SAMPLE_JPEG_B.byteLength,
      onError: () => {},
    })
    expect(summary).toMatchObject({ copied: 1, failed: 1, gaveUp: 1 })

    const [after] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.id, movie!.id))
    expect(after).toMatchObject({
      backdropSyncedPath: '/backdrop-a.jpg',
      backdropFailures: 0,
      backdropFullObjectId: null,
      backdropFullFailures: 0,
      backdropFullGaveUpPath: '/backdrop-a.jpg',
    })
  })

  it('releases the newly uploaded object without clobbering if the TMDB path changes or row is deleted mid-fetch', async () => {
    const [changingMovie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Changing Poster',
        posterPath: '/poster-a.jpg',
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 1)),
      })
      .returning()
    const [deletingMovie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Deleted Mid-Fetch',
        posterPath: '/backdrop-a.jpg',
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 2)),
      })
      .returning()

    imageHandler = async (req, res) => {
      if (req.path === '/t/p/w500/poster-a.jpg') {
        await database.db
          .update(cinemaMovies)
          .set({ posterPath: '/poster-b.png' })
          .where(eq(cinemaMovies.id, changingMovie!.id))
      }
      if (req.path === '/t/p/w500/backdrop-a.jpg') {
        await database.db
          .delete(cinemaMovies)
          .where(eq(cinemaMovies.id, deletingMovie!.id))
      }
      defaultImageHandler(req, res)
    }

    const first = await copyPendingCinemaArt(ctx, {
      imageBaseUrl: imageServer.imageBaseUrl,
    })
    expect(first).toEqual({
      copied: 0,
      replaced: 0,
      cleared: 0,
      failed: 0,
      gaveUp: 0,
      stoppedByRateLimit: false,
    })
    // Both orphaned uploads were released cleanly.
    expect(gateway.objects.size).toBe(0)
    expect(gateway.deleted).toHaveLength(2)

    const [midRow] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.id, changingMovie!.id))
    expect(midRow?.posterPath).toBe('/poster-b.png')
    expect(midRow?.posterObjectId).toBeNull()

    // Next sweep fetches the updated path.
    imageHandler = defaultImageHandler
    const second = await copyPendingCinemaArt(ctx, {
      imageBaseUrl: imageServer.imageBaseUrl,
    })
    expect(second).toEqual({
      copied: 1,
      replaced: 0,
      cleared: 0,
      failed: 0,
      gaveUp: 0,
      stoppedByRateLimit: false,
    })
    const [finalRow] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.id, changingMovie!.id))
    expect(finalRow?.posterSyncedPath).toBe('/poster-b.png')
    expect(gateway.blobs.get(finalRow!.posterObjectId!)).toEqual(SAMPLE_PNG_A)
  })

  it('stops cleanly on shutdown while a sweep is in progress', async () => {
    await database.db.insert(cinemaMovies).values({
      tmdbId: uniqueTmdbId(),
      title: 'First Movie',
      posterPath: '/poster-a.jpg',
      backdropPath: '/backdrop-a.jpg',
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 1)),
    })
    await database.db.insert(cinemaMovies).values({
      tmdbId: uniqueTmdbId(),
      title: 'Second Movie',
      posterPath: '/poster-b.png',
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 2)),
    })

    let releaseFirstRequest!: () => void
    const firstRequestStarted = new Promise<void>((resolve) => {
      let count = 0
      imageHandler = async (req, res) => {
        count += 1
        if (count === 1) {
          resolve()
          await new Promise<void>((done) => {
            releaseFirstRequest = done
          })
        }
        defaultImageHandler(req, res)
      }
    })

    const worker = createCinemaArtWorker(ctx, {
      intervalMs: 10,
      imageBaseUrl: imageServer.imageBaseUrl,
      onError: () => {},
    })
    worker.start()
    await firstRequestStarted

    const stopPromise = worker.stop()
    releaseFirstRequest()
    await stopPromise

    const requestsAtStop = imageServer.requests.length
    expect(requestsAtStop).toBe(1)
    await new Promise((resolve) => setTimeout(resolve, 40))
    // No further images or sweeps ran after stop() resolved.
    expect(imageServer.requests.length).toBe(requestsAtStop)
  })

  it('infers MIME type from path extension when TMDB omits content-type, and handles unknown IDs in update helpers', async () => {
    const [movie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Extension MIME Movie',
        posterPath: '/poster-no-ct.webp',
      })
      .returning()

    imageHandler = (req, res) => {
      if (req.path === '/t/p/w500/poster-no-ct.webp') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        res.end(Buffer.from(SAMPLE_WEBP))
        return
      }
      defaultImageHandler(req, res)
    }

    const summary = await copyPendingCinemaArt(ctx, {
      imageBaseUrl: imageServer.imageBaseUrl,
    })
    expect(summary).toEqual({
      copied: 1,
      replaced: 0,
      cleared: 0,
      failed: 0,
      gaveUp: 0,
      stoppedByRateLimit: false,
    })

    const [after] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.id, movie!.id))
    expect(gateway.objects.get(after!.posterObjectId!)?.mimeType).toBe(
      'image/webp',
    )

    // Update helpers return null cleanly for missing or malformed UUIDs.
    expect(await updateMovieArt(database.db, 'not-a-uuid', {})).toBeNull()
    expect(await updateSeriesArt(database.db, randomUUID(), {})).toBeNull()
    expect(await updateEpisodeArt(database.db, 'not-a-uuid', {})).toBeNull()
  })
})

describe('cinema-art worker end-to-end with running Gateway and browse RPCs', () => {
  let database: TestDatabase
  let gw: TestGateway
  let ctx: ModuleContext
  let app: Hono
  let viewer: TestUser
  let imageServer: Awaited<ReturnType<typeof startFakeImageServer>>
  let imageHandler: FakeImageHandler

  function defaultImageHandler(
    req: RecordedImageRequest,
    res: ServerResponse,
  ): void {
    const assets: Record<string, { bytes: Uint8Array; type: string }> = {
      '/t/p/w500/dune-poster-v1.jpg': {
        bytes: SAMPLE_JPEG_A,
        type: 'image/jpeg',
      },
      '/t/p/w500/dune-poster-v2.png': {
        bytes: SAMPLE_PNG_B,
        type: 'image/png',
      },
      '/t/p/w1280/dune-backdrop.jpg': {
        bytes: SAMPLE_JPEG_B,
        type: 'image/jpeg',
      },
      '/t/p/w500/andor-poster.png': {
        bytes: SAMPLE_PNG_A,
        type: 'image/png',
      },
      '/t/p/w500/andor-poster-v2.jpg': {
        bytes: SAMPLE_JPEG_B,
        type: 'image/jpeg',
      },
      '/t/p/w1280/andor-backdrop.webp': {
        bytes: SAMPLE_WEBP,
        type: 'image/webp',
      },
      '/t/p/original/dune-backdrop.jpg': {
        bytes: SAMPLE_PNG_A,
        type: 'image/png',
      },
      '/t/p/original/andor-backdrop.webp': {
        bytes: SAMPLE_PNG_B,
        type: 'image/png',
      },
      '/t/p/w300/andor-s01e01-v1.jpg': {
        bytes: SAMPLE_JPEG_A,
        type: 'image/jpeg',
      },
      '/t/p/w300/andor-s01e01-v2.webp': {
        bytes: SAMPLE_WEBP,
        type: 'image/webp',
      },
    }
    const found = assets[req.path]
    if (found) {
      sendImage(res, found.bytes, found.type)
      return
    }
    res.writeHead(404)
    res.end('not found')
  }

  async function attachPlayableFile(target: {
    movieId?: string
    episodeId?: string
  }): Promise<void> {
    const objectId = `vid-${randomUUID()}`
    await database.db.insert(iamObjectClaims).values({
      objectId,
      householdId: null,
      app: 'cinema',
      bytes: 1024n,
    })
    await database.db.insert(cinemaMediaFiles).values({
      objectId,
      filename: 'playable.mp4',
      movieId: target.movieId ?? null,
      episodeId: target.episodeId ?? null,
      container: 'mp4',
      kind: 'original',
    })
  }

  async function expectGatewayImage(
    signedUrl: string,
    expectedBytes: Uint8Array,
    expectedContentType: string,
  ): Promise<void> {
    expect(signedUrl.startsWith(`${gw.baseUrl}/v1/stream/`)).toBe(true)
    const res = await fetch(signedUrl)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe(expectedContentType)
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(expectedBytes)
  }

  beforeAll(async () => {
    imageHandler = defaultImageHandler
    ;[database, gw, imageServer] = await Promise.all([
      createTestDatabase(),
      startTestGateway(),
      startFakeImageServer(() => imageHandler),
    ])
    await pushAllSchemas(database)

    const gateway = createStorageGateway({
      baseUrl: gw.baseUrl,
      serviceKey: TEST_ENV.LUMAVAULT_SERVICE_KEY,
    })
    ctx = createTestContext(database, {
      env: { LUMAVAULT_GATEWAY_URL: gw.baseUrl },
      gateway,
    })
    app = createApp(ctx, await loadModules())

    viewer = await signUp(ctx, 'viewer@example.com')
    const org = await createOrganization(database.db, {
      name: 'Cinema Home',
      createdAt: new Date(),
    })
    await createMember(database.db, {
      organizationId: org.id,
      userId: viewer.id,
      role: HOUSEHOLD_OWNER_ROLE,
      createdAt: new Date(),
    })
    await createHousehold(database.db, {
      householdId: org.id,
      storageCapBytes: 10n * 2n ** 30n,
      enabledApps: ['cinema'],
      memberLimit: 5,
    })
  }, 120_000)

  beforeEach(async () => {
    await database.db.delete(cinemaMediaFiles)
    await database.db.delete(cinemaEpisodes)
    await database.db.delete(cinemaSeries)
    await database.db.delete(cinemaMovies)
    await database.db.delete(iamObjectClaims)
    imageServer.requests.length = 0
    imageHandler = defaultImageHandler
  })

  afterAll(async () => {
    gw?.stop()
    await database?.drop()
    await imageServer?.close()
  })

  it('stops sending a full backdrop left over from an older backdrop path', async () => {
    const upsertDune = (backdropPath: string) =>
      upsertMovie(database.db, {
        tmdbId: 693134,
        title: 'Dune: Part Two',
        overview: 'Paul unites with the Fremen.',
        releaseYear: 2024,
        runtimeMinutes: 166,
        posterPath: null,
        backdropPath,
        originalLanguage: null,
      })
    const movie = await upsertDune('/dune-backdrop.jpg')
    await attachPlayableFile({ movieId: movie.id })
    const client = cinemaClient(app, viewer.headers)

    await copyPendingCinemaArt(ctx, { imageBaseUrl: imageServer.imageBaseUrl })
    const synced = await client.getMovie({ movieId: movie.id })
    expect(synced.movie!.backdropFullUrl).not.toBe('')

    // TMDB moves to a new backdrop whose original cannot be copied.
    await upsertDune('/dune-backdrop-v2.jpg')
    imageHandler = (req, res) => {
      if (req.path === '/t/p/w1280/dune-backdrop-v2.jpg') {
        sendImage(res, SAMPLE_WEBP, 'image/webp')
        return
      }
      res.writeHead(404)
      res.end('not found')
    }
    await copyPendingCinemaArt(ctx, {
      imageBaseUrl: imageServer.imageBaseUrl,
      onError: () => {},
    })

    const moved = await client.getMovie({ movieId: movie.id })
    await expectGatewayImage(
      moved.movie!.backdropUrl,
      SAMPLE_WEBP,
      'image/webp',
    )
    expect(moved.movie!.backdropFullUrl).toBe('')
  })

  it('copies movie, series, and episode art into Gateway, serves signed URLs in browse, and releases replaced or cleared art', async () => {
    const movie = await upsertMovie(database.db, {
      tmdbId: 693134,
      title: 'Dune: Part Two',
      overview: 'Paul unites with the Fremen.',
      releaseYear: 2024,
      runtimeMinutes: 166,
      posterPath: '/dune-poster-v1.jpg',
      backdropPath: '/dune-backdrop.jpg',
      originalLanguage: null,
    })
    await attachPlayableFile({ movieId: movie.id })

    const series = await upsertSeries(database.db, {
      tmdbId: 83867,
      title: 'Andor',
      overview: 'Rebel spy origin.',
      firstAirYear: 2022,
      posterPath: '/andor-poster.png',
      backdropPath: '/andor-backdrop.webp',
      originalLanguage: null,
    })
    const episode = await upsertEpisode(database.db, {
      seriesId: series.id,
      tmdbId: 3918125,
      seasonNumber: 1,
      episodeNumber: 1,
      title: 'Kassa',
      overview: 'Cassian searches for his sister.',
      runtimeMinutes: 42,
      airDate: '2022-09-21',
      stillPath: '/andor-s01e01-v1.jpg',
    })
    await attachPlayableFile({ episodeId: episode.id })

    const client = cinemaClient(app, viewer.headers)

    // Before the worker runs, browse returns empty strings and never leaks TMDB paths or URLs.
    const beforeMovie = await client.getMovie({ movieId: movie.id })
    const beforeSeries = await client.getSeries({ seriesId: series.id })
    const beforeHome = await client.getHome({})
    expect(beforeMovie.movie?.posterUrl).toBe('')
    expect(beforeMovie.movie?.backdropUrl).toBe('')
    expect(beforeSeries.series?.posterUrl).toBe('')
    expect(beforeSeries.series?.backdropUrl).toBe('')
    expect(beforeSeries.series?.seasons[0]?.episodes[0]?.stillUrl).toBe('')

    const serializedBefore = JSON.stringify(
      { beforeHome, beforeMovie, beforeSeries },
      (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
    )
    expect(serializedBefore).not.toContain('tmdb.org')
    expect(serializedBefore).not.toContain('themoviedb')
    expect(serializedBefore).not.toContain('dune-poster-v1')
    expect(serializedBefore).not.toContain('andor-s01e01-v1')

    // First sweep copies all 7 art assets, two sizes of each backdrop, into the running Gateway.
    const firstSweep = await copyPendingCinemaArt(ctx, {
      imageBaseUrl: imageServer.imageBaseUrl,
    })
    expect(firstSweep).toEqual({
      copied: 7,
      replaced: 0,
      cleared: 0,
      failed: 0,
      gaveUp: 0,
      stoppedByRateLimit: false,
    })

    // Image requests target each slot's fixed TMDB size and never carry API credentials.
    expect(imageServer.requests.map((r) => r.path)).toEqual([
      '/t/p/w500/dune-poster-v1.jpg',
      '/t/p/w1280/dune-backdrop.jpg',
      '/t/p/original/dune-backdrop.jpg',
      '/t/p/w500/andor-poster.png',
      '/t/p/w1280/andor-backdrop.webp',
      '/t/p/original/andor-backdrop.webp',
      '/t/p/w300/andor-s01e01-v1.jpg',
    ])
    for (const req of imageServer.requests) {
      expect(req.search).toBe('')
      expect(req.authorization).toBeUndefined()
    }

    // Browse now returns signed Gateway URLs serving the exact image bytes and MIME types.
    const afterMovie = await client.getMovie({ movieId: movie.id })
    const afterSeries = await client.getSeries({ seriesId: series.id })
    const afterHome = await client.getHome({})
    const afterMoviesList = await client.listMovies({})
    const afterSeriesList = await client.listSeries({})

    await expectGatewayImage(
      afterMovie.movie!.posterUrl,
      SAMPLE_JPEG_A,
      'image/jpeg',
    )
    await expectGatewayImage(
      afterMovie.movie!.backdropUrl,
      SAMPLE_JPEG_B,
      'image/jpeg',
    )
    await expectGatewayImage(
      afterSeries.series!.posterUrl,
      SAMPLE_PNG_A,
      'image/png',
    )
    await expectGatewayImage(
      afterSeries.series!.backdropUrl,
      SAMPLE_WEBP,
      'image/webp',
    )
    await expectGatewayImage(
      afterMovie.movie!.backdropFullUrl,
      SAMPLE_PNG_A,
      'image/png',
    )
    await expectGatewayImage(
      afterSeries.series!.backdropFullUrl,
      SAMPLE_PNG_B,
      'image/png',
    )
    await expectGatewayImage(
      afterSeries.series!.seasons[0]!.episodes[0]!.stillUrl,
      SAMPLE_JPEG_A,
      'image/jpeg',
    )

    const serializedAfter = JSON.stringify(
      {
        afterHome,
        afterMovie,
        afterSeries,
        afterMoviesList,
        afterSeriesList,
      },
      (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
    )
    expect(serializedAfter).not.toContain('tmdb.org')
    expect(serializedAfter).not.toContain('themoviedb')
    expect(serializedAfter).not.toContain('/t/p/')
    expect(serializedAfter).not.toContain('dune-poster-v1')

    // Re-running the sweep is a no-op once synced.
    imageServer.requests.length = 0
    const noopSweep = await copyPendingCinemaArt(ctx, {
      imageBaseUrl: imageServer.imageBaseUrl,
    })
    expect(noopSweep).toEqual({
      copied: 0,
      replaced: 0,
      cleared: 0,
      failed: 0,
      gaveUp: 0,
      stoppedByRateLimit: false,
    })
    expect(imageServer.requests).toHaveLength(0)

    const [movieSynced] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.id, movie.id))
    const [seriesSynced] = await database.db
      .select()
      .from(cinemaSeries)
      .where(eq(cinemaSeries.id, series.id))
    const [episodeSynced] = await database.db
      .select()
      .from(cinemaEpisodes)
      .where(eq(cinemaEpisodes.id, episode.id))

    const oldMoviePosterId = movieSynced!.posterObjectId!
    const oldSeriesPosterId = seriesSynced!.posterObjectId!
    const oldSeriesBackdropId = seriesSynced!.backdropObjectId!
    const oldEpisodeStillId = episodeSynced!.stillObjectId!
    const oldMoviePosterUrl = afterMovie.movie!.posterUrl
    const oldSeriesPosterUrl = afterSeries.series!.posterUrl
    const oldSeriesBackdropUrl = afterSeries.series!.backdropUrl
    const oldEpisodeStillUrl =
      afterSeries.series!.seasons[0]!.episodes[0]!.stillUrl

    // All stored art claims belong to Cinema with no household billed.
    for (const objectId of [
      oldMoviePosterId,
      oldSeriesPosterId,
      oldSeriesBackdropId,
      oldEpisodeStillId,
    ]) {
      const [claim] = await database.db
        .select()
        .from(iamObjectClaims)
        .where(eq(iamObjectClaims.objectId, objectId))
      expect(claim).toMatchObject({
        objectId,
        householdId: null,
        uploadedBy: null,
        app: 'cinema',
        releasedAt: null,
      })
      const stat = await ctx.gateway.stat(objectId)
      expect(stat?.namespace).toBe(APP_NAMESPACE.cinema)
    }

    // TMDB refreshes: movie poster, series poster, and episode still change; series backdrop is removed.
    await upsertMovie(database.db, {
      tmdbId: 693134,
      title: 'Dune: Part Two',
      overview: 'Paul unites with the Fremen.',
      releaseYear: 2024,
      runtimeMinutes: 166,
      posterPath: '/dune-poster-v2.png',
      backdropPath: '/dune-backdrop.jpg',
      originalLanguage: null,
    })
    await upsertSeries(database.db, {
      tmdbId: 83867,
      title: 'Andor',
      overview: 'Rebel spy origin.',
      firstAirYear: 2022,
      posterPath: '/andor-poster-v2.jpg',
      backdropPath: null,
      originalLanguage: null,
    })
    await upsertEpisode(database.db, {
      seriesId: series.id,
      tmdbId: 3918125,
      seasonNumber: 1,
      episodeNumber: 1,
      title: 'Kassa',
      overview: 'Cassian searches for his sister.',
      runtimeMinutes: 42,
      airDate: '2022-09-21',
      stillPath: '/andor-s01e01-v2.webp',
    })

    // Pause the replacement poster fetch so we can verify zero flicker while downloading.
    let releaseReplacement!: () => void
    const replacementStarted = new Promise<void>((resolve) => {
      imageHandler = async (req, res) => {
        if (req.path === '/t/p/w500/dune-poster-v2.png') {
          resolve()
          await new Promise<void>((done) => {
            releaseReplacement = done
          })
        }
        defaultImageHandler(req, res)
      }
    })

    const replaceSweepPromise = copyPendingCinemaArt(ctx, {
      imageBaseUrl: imageServer.imageBaseUrl,
    })
    await replacementStarted

    // While the new poster is downloading, viewers still get the old active poster cleanly.
    const duringReplace = await client.getMovie({ movieId: movie.id })
    await expectGatewayImage(
      duringReplace.movie!.posterUrl,
      SAMPLE_JPEG_A,
      'image/jpeg',
    )

    releaseReplacement()
    const replaceSummary = await replaceSweepPromise
    expect(replaceSummary).toEqual({
      copied: 0,
      replaced: 3,
      cleared: 2,
      failed: 0,
      gaveUp: 0,
      stoppedByRateLimit: false,
    })

    // Browse now serves the replacement movie poster, series poster, and episode still, and empty backdrop.
    const updatedMovie = await client.getMovie({ movieId: movie.id })
    const updatedSeries = await client.getSeries({ seriesId: series.id })
    await expectGatewayImage(
      updatedMovie.movie!.posterUrl,
      SAMPLE_PNG_B,
      'image/png',
    )
    await expectGatewayImage(
      updatedMovie.movie!.backdropUrl,
      SAMPLE_JPEG_B,
      'image/jpeg',
    )
    await expectGatewayImage(
      updatedSeries.series!.posterUrl,
      SAMPLE_JPEG_B,
      'image/jpeg',
    )
    expect(updatedSeries.series!.backdropUrl).toBe('')
    expect(updatedSeries.series!.backdropFullUrl).toBe('')
    await expectGatewayImage(
      updatedSeries.series!.seasons[0]!.episodes[0]!.stillUrl,
      SAMPLE_WEBP,
      'image/webp',
    )

    // Replaced and cleared art objects are released in the quota ledger and gone from Gateway.
    for (const [oldId, oldUrl] of [
      [oldMoviePosterId, oldMoviePosterUrl],
      [oldSeriesPosterId, oldSeriesPosterUrl],
      [oldSeriesBackdropId, oldSeriesBackdropUrl],
      [oldEpisodeStillId, oldEpisodeStillUrl],
    ] as const) {
      const [claim] = await database.db
        .select()
        .from(iamObjectClaims)
        .where(eq(iamObjectClaims.objectId, oldId))
      expect(claim?.releasedAt).toBeInstanceOf(Date)
      expect(await ctx.gateway.stat(oldId)).toBeNull()
      const oldFetch = await fetch(oldUrl)
      expect(oldFetch.status).toBe(404)
    }
  })
})
