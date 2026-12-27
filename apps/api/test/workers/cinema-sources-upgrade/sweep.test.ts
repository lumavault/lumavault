import { randomUUID } from 'node:crypto'
import {
  recordReleaseFailure,
  recordReleaseSuccess,
} from '#/data/cinema/release-history/upsert-release-history.js'
import { createSource } from '#/data/cinema/source/create-source.js'
import { createTitleAudioIfNone } from '#/data/cinema/title-audio/create-title-audio.js'
import { cinemaMediaFiles, cinemaMovies } from '#/db/schemas/cinema.js'
import { cinemaPendingReleases } from '#/db/schemas/cinema/quality.js'
import { cinemaReleaseHistory } from '#/db/schemas/cinema/release-history.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import { iamObjectClaims, iamSharedLibraryCaps } from '#/db/schemas/iam.js'
import type { AddonCandidate, AddonClient } from '#/lib/addons/index.js'
import type { StorageGateway } from '#/lib/storage-gateway.js'
import { createTmdbClient } from '#/lib/tmdb/index.js'
import {
  appDataHooks,
  loadModules,
  workerDefinitions,
  type ModuleContext,
} from '#/server/modules.js'
import { SYSTEM_ACTOR } from '#/services/audit/index.js'
import { setCinemaLibraryCap } from '#/services/quotas/index.js'
import {
  CINEMA_SOURCES_UPGRADE_WORKER_ID,
  UPGRADE_CHECK_INTERVAL_MS,
  upgradeLowCopies,
} from '#/workers/cinema-sources-upgrade/index.js'
import { createTestContext } from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const NOW = new Date('2026-06-01T12:00:00Z')
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const MANIFEST_URL = 'https://alpha.example/manifest.json'
// Two hours, so sizes below land inside the 4K and 1080p bands.
const DURATION_MS = 2n * BigInt(HOUR_MS)
const GIB = 1024 ** 3
// 5 GiB per hour of the stored copy, under the 4K floor.
const SMALL_4K_BYTES = 10 * GIB

let database: TestDatabase
let ctx: ModuleContext
let deletedObjects: string[]
let offered: AddonCandidate[]
let asked: number
let nextTmdbId = 1

function ago(ms: number): Date {
  return new Date(NOW.getTime() - ms)
}

function candidate(
  label: string,
  overrides: Partial<AddonCandidate> = {},
): AddonCandidate {
  return {
    source: { kind: 'url', url: `https://cdn.example/${label}.mkv` },
    label,
    filename: null,
    resolution: '2160p',
    releaseType: 'web',
    upscaled: false,
    is3d: false,
    languages: [],
    multiAudio: false,
    titleMatch: true,
    videoCodec: 'hevc',
    audioCodec: null,
    container: null,
    hdr: null,
    sizeBytes: 20 * GIB,
    sizeScope: 'file',
    seeders: 50,
    packScope: null,
    releaseGroup: null,
    bingeGroup: null,
    ...overrides,
  }
}

const fakeAddons: AddonClient = {
  async getManifest() {
    throw new Error('not used')
  },
  async getStreams() {
    asked += 1
    return offered
  },
  async getSeriesEpisodes() {
    return []
  },
}

interface FileOptions {
  preset?: 'play_now' | '720p' | '1080p' | '4k' | null
  downloaded?: boolean
  addedDaysAgo?: number
  checkedAt?: Date | null
  /** The title's saved main audio language. */
  audioLanguage?: string
}

/** Stores a movie with one file, by default a 1080p download added a day ago. */
async function addMovieFile(options: FileOptions = {}) {
  const tmdbId = nextTmdbId++
  const [movie] = await ctx.db
    .insert(cinemaMovies)
    .values({ tmdbId, title: `Movie ${tmdbId}` })
    .returning()
  const objectId = `obj-${randomUUID()}`
  await ctx.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes: 1000n })
  const preset = options.preset === undefined ? '1080p' : options.preset
  const [file] = await ctx.db
    .insert(cinemaMediaFiles)
    .values({
      objectId,
      filename: 'video.mp4',
      container: 'mp4',
      movieId: movie!.id,
      addedAt: ago((options.addedDaysAgo ?? 1) * DAY_MS),
      upgradeCheckedAt: options.checkedAt ?? null,
      ...(preset === null
        ? {}
        : {
            height: 1080,
            videoCodec: 'h264' as const,
            durationMs: DURATION_MS,
            matchedPreset: preset,
          }),
    })
    .returning()
  if (options.downloaded ?? true) {
    await ctx.db.insert(cinemaDownloadJobs).values({
      tmdbMovieId: tmdbId,
      displayTitle: `Movie ${tmdbId}`,
      priority: 'medium',
      status: 'ready',
      mediaFileId: file!.id,
      // The job's own language is not what an upgrade asks for.
      requestedAudioLanguage: 'fr',
    })
  }
  if (options.audioLanguage) {
    await createTitleAudioIfNone(
      ctx.db,
      { kind: 'movie', tmdbId },
      options.audioLanguage,
    )
  }
  return { tmdbId, fileId: file!.id }
}

async function activeJobsFor(tmdbId: number) {
  return ctx.db
    .select()
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.tmdbMovieId, tmdbId))
    .then((rows) => rows.filter((r) => r.status === 'queued'))
}

async function checkedAt(fileId: string): Promise<Date | null> {
  const [row] = await ctx.db
    .select({ at: cinemaMediaFiles.upgradeCheckedAt })
    .from(cinemaMediaFiles)
    .where(eq(cinemaMediaFiles.id, fileId))
  return row!.at
}

beforeAll(async () => {
  database = await createTestDatabase()
  const gateway = {
    async delete(objectId: string) {
      deletedObjects.push(objectId)
    },
  } as unknown as StorageGateway
  const tmdb = {
    ...createTmdbClient({ apiKey: 'unused' }),
    async getMovieImdbId(id: number) {
      return `tt${String(id).padStart(7, '0')}`
    },
    async getMovie(id: number) {
      return {
        tmdbId: id,
        title: `Movie ${id}`,
        overview: '',
        releaseYear: 2020,
        releaseDate: '2020-03-31',
        runtimeMinutes: 120,
        posterPath: null,
        backdropPath: null,
        originalLanguage: null,
      }
    },
    async getMovieOriginalLanguage() {
      return 'en'
    },
  }
  ctx = createTestContext(database, {
    gateway,
    tmdb,
    addons: fakeAddons,
    apps: appDataHooks(await loadModules()),
  })
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  deletedObjects = []
  offered = []
  asked = 0
  await ctx.db.delete(cinemaPendingReleases)
  await ctx.db.delete(cinemaReleaseHistory)
  await ctx.db.delete(cinemaRequests)
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(iamObjectClaims)
  await ctx.db.delete(iamSharedLibraryCaps)
  await ctx.db.delete(cinemaSources)
  await createSource(ctx.db, { manifestUrl: MANIFEST_URL, name: 'Alpha' })
})

describe('upgradeLowCopies', () => {
  it('queues one upgrade job with no requests when a 4K copy exists', async () => {
    offered = [
      candidate('movie-1080p', { resolution: '1080p', sizeBytes: 4 * GIB }),
      candidate('movie-4k-web'),
    ]
    const { tmdbId, fileId } = await addMovieFile()

    const summary = await upgradeLowCopies(ctx, { now: () => NOW })

    expect(summary).toMatchObject({ checked: 1, queued: 1, failed: 0 })
    const jobs = await activeJobsFor(tmdbId)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
      kind: 'upgrade',
      priority: 'low',
      mode: 'when_ready',
    })
    expect(jobs[0]!.mediaFileId).toBeNull()
    expect(jobs[0]!.candidates!.map((c) => c.streamTitle)).toEqual([
      'movie-4k-web',
    ])
    const requests = await ctx.db
      .select()
      .from(cinemaRequests)
      .where(eq(cinemaRequests.jobId, jobs[0]!.id))
    expect(requests).toHaveLength(0)
    expect(await checkedAt(fileId)).toEqual(NOW)

    // A second pass finds the active job and the fresh check, and queues nothing more.
    const again = await upgradeLowCopies(ctx, {
      now: () => new Date(NOW.getTime() + 2 * DAY_MS),
    })
    expect(again.queued).toBe(0)
    expect(await activeJobsFor(tmdbId)).toHaveLength(1)
  })

  it("asks for the title's saved language and never falls back", async () => {
    offered = [candidate('movie-4k-hindi', { languages: ['hi'] })]
    const { tmdbId } = await addMovieFile({ audioLanguage: 'hi' })

    await upgradeLowCopies(ctx, { now: () => NOW })

    const [job] = await activeJobsFor(tmdbId)
    expect(job).toMatchObject({
      kind: 'upgrade',
      audioLanguage: 'hi',
      requestedAudioLanguage: 'hi',
      whenAudioMissing: 'stop',
      originalLanguage: 'en',
      audioCheck: true,
    })
  })

  it('stores the original language for a file in its original language', async () => {
    offered = [candidate('movie-4k-web')]
    const { tmdbId } = await addMovieFile()

    await upgradeLowCopies(ctx, { now: () => NOW })

    const [job] = await activeJobsFor(tmdbId)
    expect(job).toMatchObject({
      audioLanguage: null,
      requestedAudioLanguage: null,
      whenAudioMissing: 'stop',
      originalLanguage: 'en',
      audioCheck: true,
    })
  })

  it('records the check and queues nothing when no copy is better', async () => {
    offered = [
      candidate('movie-1080p', { resolution: '1080p', sizeBytes: 4 * GIB }),
    ]
    const { tmdbId, fileId } = await addMovieFile()

    const summary = await upgradeLowCopies(ctx, { now: () => NOW })

    expect(summary).toMatchObject({ checked: 1, queued: 0 })
    expect(await activeJobsFor(tmdbId)).toHaveLength(0)
    expect(await checkedAt(fileId)).toEqual(NOW)
  })

  it('never upgrades a hand upload, an old file, or one already at the upgrade preset', async () => {
    offered = [candidate('movie-4k-web')]
    const handUpload = await addMovieFile({ preset: null, downloaded: false })
    const unknownQuality = await addMovieFile({ preset: null })
    const old = await addMovieFile({ addedDaysAgo: 181 })
    const at4k = await addMovieFile({ preset: '4k' })

    const summary = await upgradeLowCopies(ctx, { now: () => NOW })

    expect(summary.checked).toBe(0)
    expect(asked).toBe(0)
    for (const file of [handUpload, unknownQuality, old, at4k]) {
      expect(await activeJobsFor(file.tmdbId)).toHaveLength(0)
    }
  })

  it('skips a file checked an hour ago', async () => {
    offered = [candidate('movie-4k-web')]
    const { tmdbId } = await addMovieFile({ checkedAt: ago(HOUR_MS) })

    const summary = await upgradeLowCopies(ctx, { now: () => NOW })

    expect(summary.checked).toBe(0)
    expect(asked).toBe(0)
    expect(await activeJobsFor(tmdbId)).toHaveLength(0)
  })

  it('queues nothing while the library is at the eviction threshold', async () => {
    offered = [candidate('movie-4k-web')]
    const { tmdbId, fileId } = await addMovieFile()
    await setCinemaLibraryCap(ctx, 1000n, SYSTEM_ACTOR)

    const summary = await upgradeLowCopies(ctx, { now: () => NOW })

    expect(summary.paused).toBe(true)
    expect(asked).toBe(0)
    expect(await activeJobsFor(tmdbId)).toHaveLength(0)
    expect(await checkedAt(fileId)).toBeNull()
  })

  it('releases pending objects whose time has come and keeps the rest', async () => {
    const due = `obj-${randomUUID()}`
    const later = `obj-${randomUUID()}`
    await ctx.db.insert(iamObjectClaims).values([
      { objectId: due, app: 'cinema', bytes: 500n },
      { objectId: later, app: 'cinema', bytes: 500n },
    ])
    await ctx.db.insert(cinemaPendingReleases).values([
      { objectId: due, releaseAt: ago(1000) },
      { objectId: later, releaseAt: new Date(NOW.getTime() + HOUR_MS) },
    ])

    const summary = await upgradeLowCopies(ctx, { now: () => NOW })

    expect(summary.released).toBe(1)
    expect(deletedObjects).toEqual([due])
    const pending = await ctx.db.select().from(cinemaPendingReleases)
    expect(pending.map((p) => p.objectId)).toEqual([later])
    const active = await ctx.db
      .select({ objectId: iamObjectClaims.objectId })
      .from(iamObjectClaims)
      .where(isNull(iamObjectClaims.releasedAt))
    expect(active.map((c) => c.objectId)).toEqual([later])
  })

  it('waits for a 4K torrent to reach the strong seeder bucket', async () => {
    const { tmdbId } = await addMovieFile({ preset: '1080p' })
    offered = [candidate('thin-4k', { seeders: 49 })]

    const thin = await upgradeLowCopies(ctx, { now: () => NOW })
    expect(thin).toMatchObject({ checked: 1, queued: 0, failed: 0 })
    expect(await activeJobsFor(tmdbId)).toHaveLength(0)

    offered = [candidate('strong-4k', { seeders: 50 })]
    const later = new Date(NOW.getTime() + UPGRADE_CHECK_INTERVAL_MS + 1)
    const strong = await upgradeLowCopies(ctx, { now: () => later })
    expect(strong).toMatchObject({ checked: 1, queued: 1, failed: 0 })
    expect(await activeJobsFor(tmdbId)).toHaveLength(1)
  })

  it('never upgrades to a 4K release too small for its tier', async () => {
    const { tmdbId } = await addMovieFile({ preset: '1080p' })
    const small = candidate('small-4k', {
      seeders: 576,
      sizeBytes: SMALL_4K_BYTES,
    })
    offered = [small]

    const alone = await upgradeLowCopies(ctx, { now: () => NOW })
    expect(alone).toMatchObject({ checked: 1, queued: 0, failed: 0 })
    expect(await activeJobsFor(tmdbId)).toHaveLength(0)

    // A larger one with fewer seeders in the same seeder bucket is the only one taken.
    offered = [small, candidate('full-4k', { seeders: 89 })]
    const later = new Date(NOW.getTime() + UPGRADE_CHECK_INTERVAL_MS + 1)
    const both = await upgradeLowCopies(ctx, { now: () => later })
    expect(both).toMatchObject({ checked: 1, queued: 1, failed: 0 })
    const [job] = await activeJobsFor(tmdbId)
    expect(job!.candidates!.map((c) => c.streamTitle)).toEqual(['full-4k'])
  })

  it('still upgrades to a higher quality tier over a remembered lower-tier torrent and demotes bad 4K hashes', async () => {
    const remembered1080pHash = '1'.repeat(40)
    const bad4kHash = '2'.repeat(40)
    const fresh4kHash = '3'.repeat(40)
    const { tmdbId } = await addMovieFile({ preset: '1080p' })
    await recordReleaseSuccess(ctx.db, {
      target: { kind: 'movie', tmdbMovieId: tmdbId },
      infoHash: remembered1080pHash,
    })
    await recordReleaseFailure(ctx.db, {
      target: { kind: 'movie', tmdbMovieId: tmdbId },
      infoHash: bad4kHash,
    })
    offered = [
      candidate('remembered-1080p', {
        source: {
          kind: 'torrent',
          infoHash: remembered1080pHash,
          fileIndex: 0,
          trackers: [],
        },
        resolution: '1080p',
        sizeBytes: 4 * GIB,
        seeders: 900,
      }),
      candidate('bad-4k', {
        source: {
          kind: 'torrent',
          infoHash: bad4kHash,
          fileIndex: 0,
          trackers: [],
        },
        resolution: '2160p',
        sizeBytes: 20 * GIB,
        seeders: 500,
      }),
      candidate('fresh-4k', {
        source: {
          kind: 'torrent',
          infoHash: fresh4kHash,
          fileIndex: 0,
          trackers: [],
        },
        resolution: '2160p',
        sizeBytes: 20 * GIB,
        seeders: 60,
      }),
    ]

    const summary = await upgradeLowCopies(ctx, { now: () => NOW })

    expect(summary).toMatchObject({ checked: 1, queued: 1, failed: 0 })
    const jobs = await activeJobsFor(tmdbId)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]!.candidates!.map((c) => c.infoHash)).toEqual([
      fresh4kHash,
      bad4kHash,
    ])
  })
})

describe('upgrade worker registration', () => {
  it('shows on the Workers page', async () => {
    const defs = workerDefinitions(await loadModules())
    expect(defs.map((d) => d.id)).toContain(CINEMA_SOURCES_UPGRADE_WORKER_ID)
  })
})
