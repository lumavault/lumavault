import { randomUUID } from 'node:crypto'
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { getMediaFileById } from '#/data/cinema/media-file/get-media-file.js'
import { createVideoVariant } from '#/data/cinema/video-variant/create-video-variant.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import type {
  StorageGateway,
  StoredObject,
  UploadObjectInput,
} from '#/lib/storage-gateway.js'
import { createTmdbClient, TmdbError } from '#/lib/tmdb/index.js'
import type { ModuleContext } from '#/server/modules.js'
import { APP_NAMESPACE } from '#/services/quotas/index.js'
import {
  createCinemaMatcher,
  matchUnmatchedMediaFiles,
} from '#/workers/cinema-matcher/index.js'
import { createTestContext } from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

interface RecordedTmdbRequest {
  path: string
  searchParams: URLSearchParams
}

type FakeTmdbHandler = (
  req: RecordedTmdbRequest,
  res: ServerResponse,
) => void | Promise<void>

class FakeGateway implements StorageGateway {
  objects = new Map<string, StoredObject>()
  deleted: string[] = []

  async stat(objectId: string): Promise<StoredObject | null> {
    return this.objects.get(objectId) ?? null
  }
  async readHead(): Promise<Uint8Array | null> {
    return null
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
    this.objects.set(id, stored)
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
  async getDiskUsage(): Promise<never> {
    throw new Error('not used')
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

const FIXED_NOW = () => Date.UTC(2026, 10, 28)

describe('cinema-matcher worker', () => {
  let database: TestDatabase
  let gateway: FakeGateway
  let tmdbServer: Server
  let tmdbBaseUrl: string
  let tmdbRequests: RecordedTmdbRequest[] = []
  let tmdbHandler: FakeTmdbHandler
  let ctx: ModuleContext

  function defaultTmdbHandler(
    req: RecordedTmdbRequest,
    res: ServerResponse,
  ): void {
    const q = (req.searchParams.get('query') ?? '').toLowerCase()

    if (req.path === '/3/search/movie') {
      if (q === 'dune part two') {
        sendJson(res, 200, {
          results: [
            {
              id: 693134,
              title: 'Dune: Part Two',
              overview: 'Paul unites with the Fremen.',
              release_date: '2024-02-27',
            },
          ],
        })
        return
      }
      if (q === 'dune') {
        sendJson(res, 200, {
          results: [
            {
              id: 438631,
              title: 'Dune',
              overview: '2021 adaptation.',
              release_date: '2021-09-15',
            },
            {
              id: 841,
              title: 'Dune',
              overview: '1984 adaptation.',
              release_date: '1984-12-14',
            },
          ],
        })
        return
      }
      if (q === 'the matrix') {
        sendJson(res, 200, {
          results: [
            {
              id: 603,
              title: 'The Matrix',
              overview: 'A hacker learns the truth.',
              release_date: '1999-03-31',
            },
          ],
        })
        return
      }
      sendJson(res, 200, { results: [] })
      return
    }

    if (req.path === '/3/search/tv') {
      if (q === 'breaking bad') {
        sendJson(res, 200, {
          results: [
            {
              id: 1396,
              name: 'Breaking Bad',
              overview: 'A chemistry teacher turns to crime.',
              first_air_date: '2008-01-20',
            },
          ],
        })
        return
      }
      sendJson(res, 200, { results: [] })
      return
    }

    if (req.path === '/3/movie/693134') {
      sendJson(res, 200, {
        id: 693134,
        title: 'Dune: Part Two',
        overview: 'Paul unites with the Fremen.',
        release_date: '2024-02-27',
        runtime: 166,
        poster_path: '/dune2-poster.jpg',
        backdrop_path: '/dune2-backdrop.jpg',
      })
      return
    }

    if (req.path === '/3/movie/603') {
      sendJson(res, 200, {
        id: 603,
        title: 'The Matrix',
        overview: 'A hacker learns the truth.',
        release_date: '1999-03-31',
        runtime: 136,
        poster_path: '/matrix-poster.jpg',
        backdrop_path: '/matrix-backdrop.jpg',
      })
      return
    }

    if (req.path === '/3/tv/1396') {
      sendJson(res, 200, {
        id: 1396,
        name: 'Breaking Bad',
        overview: 'A chemistry teacher turns to crime.',
        first_air_date: '2008-01-20',
        poster_path: '/bb-poster.jpg',
        backdrop_path: '/bb-backdrop.jpg',
        seasons: [
          {
            season_number: 1,
            name: 'Season 1',
            episode_count: 7,
            air_date: '2008-01-20',
          },
        ],
      })
      return
    }

    if (req.path === '/3/tv/1396/season/1') {
      sendJson(res, 200, {
        season_number: 1,
        episodes: [
          {
            id: 62085,
            episode_number: 1,
            name: 'Pilot',
            overview: 'Walter White gets a diagnosis.',
            air_date: '2008-01-20',
            runtime: 58,
            still_path: '/bb-s01e01.jpg',
          },
          {
            id: 62086,
            episode_number: 2,
            name: "Cat's in the Bag...",
            overview: 'Walt and Jesse deal with the aftermath.',
            air_date: '2008-01-27',
            runtime: 48,
            still_path: '/bb-s01e02.jpg',
          },
        ],
      })
      return
    }

    sendJson(res, 404, { status_code: 34, status_message: 'not found' })
  }

  async function seedUnmatchedFile(filename: string): Promise<{
    id: string
    objectId: string
  }> {
    const objectId = `obj-${randomUUID()}`
    gateway.objects.set(objectId, {
      id: objectId,
      namespace: APP_NAMESPACE.cinema,
      sizeBytes: 1_000_000n,
      sha256Digest: '0'.repeat(64),
      mimeType: 'video/mp4',
      filename,
      createdAt: new Date(),
    })
    await database.db.insert(iamObjectClaims).values({
      objectId,
      householdId: null,
      app: 'cinema',
      bytes: 1_000_000n,
    })
    const [row] = await database.db
      .insert(cinemaMediaFiles)
      .values({ filename, kind: 'original' })
      .returning()
    await createVideoVariant(database.db, row!.id, objectId)
    return { id: row!.id, objectId }
  }

  beforeAll(async () => {
    tmdbServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const recorded: RecordedTmdbRequest = {
        path: url.pathname,
        searchParams: url.searchParams,
      }
      tmdbRequests.push(recorded)
      Promise.resolve(tmdbHandler(recorded, res)).catch((err: unknown) => {
        res.writeHead(500)
        res.end(String(err))
      })
    })
    await new Promise<void>((resolve) =>
      tmdbServer.listen(0, '127.0.0.1', resolve),
    )
    const address = tmdbServer.address() as AddressInfo
    tmdbBaseUrl = `http://127.0.0.1:${address.port}/3`

    database = await createTestDatabase()
    gateway = new FakeGateway()
    const tmdb = createTmdbClient({
      apiKey: 'worker-test-key',
      baseUrl: tmdbBaseUrl,
      maxRetries: 1,
      initialBackoffMs: 1,
      sleep: async () => {},
    })
    ctx = createTestContext(database, { gateway, tmdb })
  })

  beforeEach(async () => {
    await database.db.delete(cinemaMediaFiles)
    await database.db.delete(cinemaEpisodes)
    await database.db.delete(cinemaSeries)
    await database.db.delete(cinemaMovies)
    await database.db.delete(iamObjectClaims)
    gateway.objects.clear()
    gateway.deleted = []
    tmdbRequests = []
    tmdbHandler = defaultTmdbHandler
  })

  afterAll(async () => {
    await database?.drop()
    await new Promise<void>((resolve, reject) =>
      tmdbServer.close((err) => (err ? reject(err) : resolve())),
    )
  })

  it('matches common movie and episode filenames, shares one series row, and leaves uncertain files unmatched', async () => {
    const dune = await seedUnmatchedFile('Dune.Part.Two.2024.2160p.WEB-DL.mp4')
    const matrix = await seedUnmatchedFile('The Matrix (1999).mp4')
    const bb1 = await seedUnmatchedFile('Breaking.Bad.S01E01.720p.BluRay.mp4')
    const bb2 = await seedUnmatchedFile('Breaking.Bad.1x02.mp4')
    const ambiguous = await seedUnmatchedFile('Dune.mp4')
    const unknown = await seedUnmatchedFile('IMG_4821.mov')

    const summary = await matchUnmatchedMediaFiles(ctx, { now: FIXED_NOW })
    expect(summary).toEqual({
      matched: 4,
      skipped: 2,
      stoppedByCatalogError: false,
    })

    const duneFile = await getMediaFileById(database.db, dune.id)
    expect(duneFile?.movie).toMatchObject({
      tmdbId: 693134,
      title: 'Dune: Part Two',
      posterPath: '/dune2-poster.jpg',
      backdropPath: '/dune2-backdrop.jpg',
    })

    const matrixFile = await getMediaFileById(database.db, matrix.id)
    expect(matrixFile?.movie).toMatchObject({
      tmdbId: 603,
      title: 'The Matrix',
    })

    const ep1File = await getMediaFileById(database.db, bb1.id)
    const ep2File = await getMediaFileById(database.db, bb2.id)
    expect(ep1File?.series?.tmdbId).toBe(1396)
    expect(ep2File?.series?.id).toBe(ep1File?.series?.id)
    expect(ep1File?.episode).toMatchObject({
      seasonNumber: 1,
      episodeNumber: 1,
      title: 'Pilot',
      stillPath: '/bb-s01e01.jpg',
    })
    expect(ep2File?.episode).toMatchObject({
      seasonNumber: 1,
      episodeNumber: 2,
      title: "Cat's in the Bag...",
      stillPath: '/bb-s01e02.jpg',
    })

    const seriesRows = await database.db.select().from(cinemaSeries)
    expect(seriesRows).toHaveLength(1)

    // Both episodes reused the same per-sweep TMDB series and season lookup.
    expect(tmdbRequests.filter((r) => r.path === '/3/tv/1396')).toHaveLength(1)
    expect(
      tmdbRequests.filter((r) => r.path === '/3/tv/1396/season/1'),
    ).toHaveLength(1)

    // Ambiguous and unrecognized files stay unmatched.
    const ambiguousFile = await getMediaFileById(database.db, ambiguous.id)
    const unknownFile = await getMediaFileById(database.db, unknown.id)
    expect(ambiguousFile?.movie).toBeNull()
    expect(ambiguousFile?.episode).toBeNull()
    expect(unknownFile?.movie).toBeNull()
    expect(unknownFile?.episode).toBeNull()
  })

  it('does not overwrite an existing original file in the background', async () => {
    const first = await seedUnmatchedFile('The.Matrix.1999.1080p.mp4')
    const duplicate = await seedUnmatchedFile('The.Matrix.1999.2160p.mp4')

    const summary = await matchUnmatchedMediaFiles(ctx, { now: FIXED_NOW })
    expect(summary).toEqual({
      matched: 1,
      skipped: 1,
      stoppedByCatalogError: false,
    })

    const firstAfter = await getMediaFileById(database.db, first.id)
    const duplicateAfter = await getMediaFileById(database.db, duplicate.id)
    expect(firstAfter?.movie?.tmdbId).toBe(603)
    expect(duplicateAfter?.movie).toBeNull()
    expect(gateway.deleted).toEqual([])
  })

  it('does not overwrite a manual match made while TMDB is being fetched', async () => {
    const file = await seedUnmatchedFile('The.Matrix.1999.mp4')
    const [manualMovie] = await database.db
      .insert(cinemaMovies)
      .values({
        tmdbId: 693134,
        title: 'Dune: Part Two',
        releaseYear: 2024,
      })
      .returning()

    tmdbHandler = async (req, res) => {
      if (req.path === '/3/movie/603') {
        await database.db
          .update(cinemaMediaFiles)
          .set({ movieId: manualMovie!.id })
          .where(eq(cinemaMediaFiles.id, file.id))
      }
      defaultTmdbHandler(req, res)
    }

    const summary = await matchUnmatchedMediaFiles(ctx, { now: FIXED_NOW })
    expect(summary).toEqual({
      matched: 0,
      skipped: 1,
      stoppedByCatalogError: false,
    })
    const after = await getMediaFileById(database.db, file.id)
    expect(after?.movie?.tmdbId).toBe(693134)
  })

  it('backs off uncertain files until cooldown expires', async () => {
    await seedUnmatchedFile('IMG_4821.mov')
    let currentTime = FIXED_NOW()
    const matcher = createCinemaMatcher(ctx, {
      uncertainRetryMs: 60_000,
      now: () => currentTime,
      onError: () => {},
    })

    await matcher.runOnce()
    expect(tmdbRequests).toHaveLength(1)

    // Still inside cooldown: no new TMDB call is made.
    currentTime += 30_000
    await matcher.runOnce()
    expect(tmdbRequests).toHaveLength(1)

    // Once cooldown expires, the file is checked again.
    currentTime += 30_000
    await matcher.runOnce()
    expect(tmdbRequests).toHaveLength(2)
  })

  it('retries on a later run when TMDB is down or rate-limits', async () => {
    const file = await seedUnmatchedFile('Dune.Part.Two.2024.mp4')
    const errors: unknown[] = []
    const matcher = createCinemaMatcher(ctx, {
      now: FIXED_NOW,
      onError: (err) => errors.push(err),
    })

    // First sweep: TMDB returns 503.
    tmdbHandler = (_req, res) => {
      sendJson(res, 503, { status_message: 'unavailable' })
    }
    const downSummary = await matcher.runOnce()
    expect(downSummary).toEqual({
      matched: 0,
      skipped: 0,
      stoppedByCatalogError: true,
    })
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(TmdbError)
    expect((await getMediaFileById(database.db, file.id))?.movie).toBeNull()

    // Second sweep: TMDB returns 429.
    tmdbHandler = (_req, res) => {
      sendJson(res, 429, { status_message: 'rate limited' })
    }
    const rateSummary = await matcher.runOnce()
    expect(rateSummary).toEqual({
      matched: 0,
      skipped: 0,
      stoppedByCatalogError: true,
    })
    expect(errors).toHaveLength(2)

    // Third sweep: TMDB recovers and the file matches cleanly.
    tmdbHandler = defaultTmdbHandler
    const recovered = await matcher.runOnce()
    expect(recovered).toEqual({
      matched: 1,
      skipped: 0,
      stoppedByCatalogError: false,
    })
    expect((await getMediaFileById(database.db, file.id))?.movie?.tmdbId).toBe(
      693134,
    )
  })

  it('backs off a file whose match keeps failing with a non-TMDB error, without blocking others', async () => {
    const broken = await seedUnmatchedFile('Dune.Part.Two.2024.mp4')
    const healthy = await seedUnmatchedFile('The Matrix (1999).mp4')
    let failSearch = true
    const brokenCtx = {
      ...ctx,
      tmdb: {
        ...ctx.tmdb!,
        async search(query: string, kind: 'movie' | 'series') {
          if (failSearch && query.toLowerCase().includes('dune')) {
            throw new Error('parse failure')
          }
          return ctx.tmdb!.search(query, kind)
        },
      },
    }
    const errors: unknown[] = []
    let currentTime = FIXED_NOW()
    const sweep = (options: { ignoreFailureBackoff?: boolean } = {}) =>
      matchUnmatchedMediaFiles(brokenCtx, {
        now: () => currentTime,
        onError: (err) => errors.push(err),
        ...options,
      })
    const retryOf = async () => {
      const [row] = await database.db
        .select()
        .from(cinemaMediaFiles)
        .where(eq(cinemaMediaFiles.id, broken.id))
      return row!
    }

    // The failing file is counted and backed off; the file after it still matches.
    expect(await sweep()).toEqual({
      matched: 1,
      skipped: 1,
      stoppedByCatalogError: false,
    })
    expect(errors).toHaveLength(1)
    expect(
      (await getMediaFileById(database.db, healthy.id))?.movie,
    ).not.toBeNull()
    const first = await retryOf()
    expect(first.matchFailures).toBe(1)
    const waitMs = first.nextMatchAt!.getTime() - currentTime
    expect(waitMs).toBeGreaterThanOrEqual(48_000)
    expect(waitMs).toBeLessThanOrEqual(72_000)

    // Thirty seconds later it is not due: no new try, no new log line.
    currentTime += 30_000
    expect(await sweep()).toEqual({
      matched: 0,
      skipped: 0,
      stoppedByCatalogError: false,
    })
    expect(errors).toHaveLength(1)

    // A manual pass ignores the backoff; once the error is gone the file matches and resets.
    failSearch = false
    expect(await sweep({ ignoreFailureBackoff: true })).toEqual({
      matched: 1,
      skipped: 0,
      stoppedByCatalogError: false,
    })
    expect(await retryOf()).toMatchObject({
      matchFailures: 0,
      nextMatchAt: null,
    })
  })

  it('skips silently when TMDB_API_KEY is not configured', async () => {
    await seedUnmatchedFile('Dune.Part.Two.2024.mp4')
    const unconfiguredCtx = createTestContext(database, { gateway })
    const errors: unknown[] = []

    const summary = await matchUnmatchedMediaFiles(unconfiguredCtx, {
      now: FIXED_NOW,
      onError: (err) => errors.push(err),
    })
    expect(summary).toEqual({
      matched: 0,
      skipped: 0,
      stoppedByCatalogError: true,
    })
    expect(errors).toEqual([])
  })

  it('stops cleanly on shutdown while a sweep is in progress', async () => {
    await seedUnmatchedFile('Dune.Part.Two.2024.mp4')
    await seedUnmatchedFile('The.Matrix.1999.mp4')

    let releaseFirstRequest!: () => void
    const firstRequestStarted = new Promise<void>((resolve) => {
      let count = 0
      tmdbHandler = async (req, res) => {
        count += 1
        if (count === 1) {
          resolve()
          await new Promise<void>((done) => {
            releaseFirstRequest = done
          })
        }
        defaultTmdbHandler(req, res)
      }
    })

    const matcher = createCinemaMatcher(ctx, {
      intervalMs: 10,
      now: FIXED_NOW,
      onError: () => {},
    })
    matcher.start()
    await firstRequestStarted

    const stopPromise = matcher.stop()
    releaseFirstRequest()
    await stopPromise

    const requestsAtStop = tmdbRequests.length
    await new Promise((resolve) => setTimeout(resolve, 40))
    // No further sweeps ran after stop() resolved.
    expect(tmdbRequests.length).toBe(requestsAtStop)
  })

  it('clears the uncertain-file backoff when runOnce bypasses it', async () => {
    const file = await seedUnmatchedFile('Dune.Part.Two.2024.mp4')
    tmdbHandler = (_req, res) => {
      sendJson(res, 200, { results: [] })
    }

    const matcher = createCinemaMatcher(ctx, {
      now: FIXED_NOW,
      onError: () => {},
    })

    // First sweep finds no hit and puts the file in the 15-minute uncertain backoff.
    expect(await matcher.runOnce()).toEqual({
      matched: 0,
      skipped: 1,
      stoppedByCatalogError: false,
    })
    const requestsAfterFirst = tmdbRequests.length
    expect(requestsAfterFirst).toBeGreaterThan(0)

    // Even after TMDB starts returning the match, a normal pass skips the backed-off file.
    tmdbHandler = defaultTmdbHandler
    expect(await matcher.runOnce()).toEqual({
      matched: 0,
      skipped: 1,
      stoppedByCatalogError: false,
    })
    expect(tmdbRequests.length).toBe(requestsAfterFirst)

    // An on-demand pass with bypassBackoff retries and matches immediately.
    expect(await matcher.runOnce({ bypassBackoff: true })).toEqual({
      matched: 1,
      skipped: 0,
      stoppedByCatalogError: false,
    })
    expect((await getMediaFileById(database.db, file.id))?.movie?.tmdbId).toBe(
      693134,
    )
  })
})
