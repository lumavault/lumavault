import { COPY_STEPS } from '#/data/cinema/download-job/constants.js'
import type { QualityPresetValue } from '#/data/cinema/media-file/types.js'
import { createObjectLayout } from '#/data/cinema/object-layout/create-object-layout.js'
import { createSource } from '#/data/cinema/source/create-source.js'
import { createVideoVariant } from '#/data/cinema/video-variant/create-video-variant.js'
import { createInstanceSettingsIfMissing } from '#/data/iam/instance-settings/create-instance-settings.js'
import { setSharedLibraryCapBytes } from '#/data/iam/shared-library-cap/update-shared-library-cap.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import type { AddonCandidate, AddonClient } from '#/lib/addons/index.js'
import {
  appDataHooks,
  loadModules,
  workerDefinitions,
  type ModuleContext,
} from '#/server/modules.js'
import { CONVERSION_RULE_VERSION } from '#/services/cinema-sources/index.js'
import {
  backfillCopies,
  CINEMA_SOURCES_COPY_BACKFILL_WORKER_ID,
  COPY_BACKFILL_BATCH_SIZE,
  COPY_BACKFILL_SHOW_MISS_CAP,
} from '#/workers/cinema-sources-copy-backfill/index.js'
import {
  REDOWNLOAD_ACTIVE_CAP,
  REDOWNLOAD_SHOW_CAP,
} from '#/workers/cinema-sources-redownload/index.js'
import {
  addEpisode,
  addMovie,
  claimObject,
} from '#test/support/cinema-objects.js'
import { videoLayout, VIDEOS } from '#test/support/cinema-videos.js'
import { createTestContext } from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { fakeTmdbClient } from '#test/support/tmdb.js'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const HOUR_MS = 60 * 60 * 1000
const DURATION_MS = 2n * BigInt(HOUR_MS)
const GB = 10n ** 9n
const GIB = 1024 ** 3

const DOWN_SOURCE_URL = 'https://down.example/manifest.json'

let database: TestDatabase
let ctx: ModuleContext
let offered: AddonCandidate[]
// IMDb IDs whose source lookup fails.
let failing: Set<string>
let nextTmdbId = 1

const imdbId = (tmdbId: number) => `tt${String(tmdbId).padStart(7, '0')}`

function release(
  resolution: AddonCandidate['resolution'],
  sizeGib: number,
  releaseType: AddonCandidate['releaseType'] = 'web',
): AddonCandidate {
  const label = `movie-${resolution}-${releaseType}`
  return {
    source: { kind: 'url', url: `https://cdn.example/${label}.mkv` },
    label,
    filename: null,
    resolution,
    releaseType,
    upscaled: false,
    is3d: false,
    languages: [],
    multiAudio: false,
    titleMatch: true,
    videoCodec: 'hevc',
    audioCodec: null,
    container: null,
    hdr: null,
    sizeBytes: sizeGib * GIB,
    sizeScope: 'file',
    seeders: 50,
    packScope: null,
    releaseGroup: null,
    bingeGroup: null,
  }
}

const fakeAddons: AddonClient = {
  async getManifest() {
    throw new Error('not used')
  },
  async getStreams(manifestUrl, target) {
    if (manifestUrl === DOWN_SOURCE_URL || failing.has(target.imdbId)) {
      throw new Error('source is down')
    }
    return offered
  },
  async getSeriesEpisodes() {
    return []
  },
}

interface FileOptions {
  video?: keyof typeof VIDEOS
  codec?: 'h264' | 'hevc' | 'av1'
  preset?: QualityPresetValue
  /** Hours since the file was added. */
  age?: number
  sizeBytes?: bigint
  values?: Partial<typeof cinemaMediaFiles.$inferInsert>
}

/** Stores a file made by the current rule, by default a 1080p H.264 one with no copies. */
async function addFile(
  target: { movieId: string } | { episodeId: string },
  options: FileOptions = {},
): Promise<string> {
  const [file] = await ctx.db
    .insert(cinemaMediaFiles)
    .values({
      filename: 'video.mp4',
      container: 'mp4',
      height: 1080,
      videoCodec: options.codec ?? 'h264',
      durationMs: DURATION_MS,
      matchedPreset: options.preset ?? '1080p',
      conversionRuleVersion: CONVERSION_RULE_VERSION,
      addedAt: new Date(Date.now() - (options.age ?? 1) * HOUR_MS),
      ...target,
      ...options.values,
    })
    .returning()
  const objectId = await claimObject(database, options.sizeBytes ?? 1000n)
  await createVideoVariant(ctx.db, file!.id, objectId)
  await createObjectLayout(
    ctx.db,
    objectId,
    videoLayout(VIDEOS[options.video ?? 'h264_1080p']),
  )
  return file!.id
}

async function addMovieFile(options: FileOptions = {}) {
  const tmdbId = nextTmdbId++
  const movie = await addMovie(database, tmdbId)
  return { tmdbId, fileId: await addFile({ movieId: movie.id }, options) }
}

/** Adds a show with that many episodes and returns their IDs, first episode first. */
async function addShow(showId: number, episodes: number): Promise<string[]> {
  const { series, episode } = await addEpisode(database, showId, 1)
  const ids = [episode.id]
  for (let number = 2; number <= episodes; number++) {
    const [next] = await ctx.db
      .insert(cinemaEpisodes)
      .values({
        seriesId: series.id,
        tmdbId: showId * 100 + number,
        seasonNumber: 1,
        episodeNumber: number,
        title: `Episode ${number}`,
      })
      .returning()
    ids.push(next!.id)
  }
  return ids
}

async function jobs() {
  return ctx.db
    .select()
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.kind, 'redownload'))
    .orderBy(cinemaDownloadJobs.createdAt)
}

/** Adds that many re-downloads of titles the library does not hold. */
async function addOtherRedownloads(
  amount: number,
  values: Partial<typeof cinemaDownloadJobs.$inferInsert> = {},
) {
  await ctx.db.insert(cinemaDownloadJobs).values(
    Array.from({ length: amount }, () => ({
      tmdbMovieId: nextTmdbId++,
      displayTitle: 'Another title',
      kind: 'redownload' as const,
      priority: 'low' as const,
      ...values,
    })),
  )
}

/** The movie queued for its copies, whose job is then ended so another may be. */
async function takeQueuedMovie(): Promise<number | null> {
  const [job] = await ctx.db
    .update(cinemaDownloadJobs)
    .set({ status: 'cancelled' })
    .where(
      and(
        eq(cinemaDownloadJobs.kind, 'redownload'),
        eq(cinemaDownloadJobs.status, 'queued'),
      ),
    )
    .returning()
  return job?.tmdbMovieId ?? null
}

async function backfillOf(fileId: string) {
  const [row] = await ctx.db
    .select({
      state: cinemaMediaFiles.backfillState,
      reason: cinemaMediaFiles.backfillReason,
    })
    .from(cinemaMediaFiles)
    .where(eq(cinemaMediaFiles.id, fileId))
  return row
}

beforeAll(async () => {
  database = await createTestDatabase()
  ctx = createTestContext(database, {
    tmdb: fakeTmdbClient({
      getMovieImdbId: async (id) => imdbId(id),
      getSeriesImdbId: async (id) => imdbId(id),
      getSeries: async (id) => ({
        tmdbId: id,
        title: `Show ${id}`,
        overview: '',
        firstAirYear: 2020,
        status: null,
        nextEpisodeToAir: null,
        posterPath: null,
        backdropPath: null,
        originalLanguage: 'en',
        seasons: [],
      }),
      getMovieOriginalLanguage: async () => 'en',
      getSeriesOriginalLanguage: async () => 'en',
      getMovie: async (id) => ({
        tmdbId: id,
        title: `Movie ${id}`,
        overview: '',
        releaseYear: 2020,
        releaseDate: '2020-03-31',
        runtimeMinutes: 120,
        posterPath: null,
        backdropPath: null,
        originalLanguage: 'en',
      }),
    }),
    addons: fakeAddons,
    apps: appDataHooks(await loadModules()),
  })
  await createInstanceSettingsIfMissing(ctx.db)
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  offered = [
    release('1080p', 4),
    release('2160p', 20),
    release('2160p', 60, 'remux'),
  ]
  failing = new Set()
  await setSharedLibraryCapBytes(ctx.db, 'cinema', null)
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(iamObjectClaims)
  await ctx.db.delete(cinemaSources)
  await createSource(ctx.db, {
    manifestUrl: 'https://alpha.example/manifest.json',
    name: 'Alpha',
  })
})

describe('backfillCopies', () => {
  it('queues HEVC and AV1 originals first, newest first, with 4K remuxes last in each group', async () => {
    const h264 = await addMovieFile({ age: 1 })
    const h264Remux = await addMovieFile({
      video: 'h264_4k',
      preset: '4k_remux',
      age: 0,
    })
    const h264Old = await addMovieFile({ age: 9 })
    const hevcRemux = await addMovieFile({
      video: 'hevc_4k_hdr_remux',
      codec: 'hevc',
      preset: '4k_remux',
      age: 2,
    })
    const hevc = await addMovieFile({
      video: 'hevc_1080p',
      codec: 'hevc',
      age: 8,
    })
    const av1 = await addMovieFile({
      video: 'av1_4k_hdr',
      codec: 'av1',
      preset: '4k',
      age: 7,
    })

    expect(await backfillCopies(ctx)).toMatchObject({ queued: 6, errors: 0 })

    expect((await jobs()).map((job) => job.tmdbMovieId)).toEqual(
      [av1, hevc, hevcRemux, h264, h264Old, h264Remux].map((f) => f.tmdbId),
    )
  })

  it('queues a lowest-priority job and records why on the file', async () => {
    const { fileId } = await addMovieFile()

    expect((await backfillCopies(ctx)).queued).toBe(1)

    expect(await jobs()).toMatchObject([
      {
        status: 'queued',
        priority: 'low',
        redownloadReason: 'missing_copies',
      },
    ])
    expect(await backfillOf(fileId)).toEqual({
      state: 'queued',
      reason: 'missing_copies',
    })
  })

  it.each([
    ['queued', null],
    ...COPY_STEPS.map((step) => ['downloading', step] as const),
  ] as const)(
    'counts re-downloads that are %s at step %s toward the most at once',
    async (status, downloaderStep) => {
      await addMovieFile()
      await addMovieFile({ age: 2 })
      await addOtherRedownloads(REDOWNLOAD_ACTIVE_CAP - 1, {
        status,
        downloaderStep,
      })

      expect(await backfillCopies(ctx)).toMatchObject({
        busy: false,
        queued: 1,
      })
      expect(await backfillCopies(ctx)).toMatchObject({ busy: true, queued: 0 })
      expect(await jobs()).toHaveLength(REDOWNLOAD_ACTIVE_CAP)
    },
  )

  it('queues at most a few episodes of one show, and goes on to other titles', async () => {
    const showId = nextTmdbId++
    for (const episodeId of await addShow(showId, REDOWNLOAD_SHOW_CAP + 1)) {
      await addFile({ episodeId })
    }
    const movie = await addMovieFile({ age: 2 })

    expect(await backfillCopies(ctx)).toMatchObject({
      queued: REDOWNLOAD_SHOW_CAP + 1,
    })
    const queued = await jobs()
    expect(queued.filter((job) => job.tmdbSeriesId === showId)).toHaveLength(
      REDOWNLOAD_SHOW_CAP,
    )
    expect(queued.at(-1)!.tmdbMovieId).toBe(movie.tmdbId)
    // The show's queued episodes still count on the next pass.
    expect(await backfillCopies(ctx)).toMatchObject({ busy: false, queued: 0 })
  })

  it('stops at a title whose new original and copies would cross the eviction line', async () => {
    // Its replacement adds 10 GB and 4.05 GB of copies to the 10 GB held, so 24.05 GB in all.
    const { fileId } = await addMovieFile({ sizeBytes: 10n * GB })
    // Fits by itself, but not on top of the first: its copies take another 4.05 GB.
    await addMovieFile({ age: 5 })

    await setSharedLibraryCapBytes(ctx.db, 'cinema', 26n * GB)
    expect(await backfillCopies(ctx)).toMatchObject({ full: true, queued: 0 })
    expect(await jobs()).toHaveLength(0)
    expect((await backfillOf(fileId))!.state).toBeNull()

    await setSharedLibraryCapBytes(ctx.db, 'cinema', 27n * GB)
    expect(await backfillCopies(ctx)).toMatchObject({ full: true, queued: 1 })
    // The first is not stored yet, so the next pass still counts it.
    expect(await backfillCopies(ctx)).toMatchObject({ full: true, queued: 0 })

    await setSharedLibraryCapBytes(ctx.db, 'cinema', 40n * GB)
    expect(await backfillCopies(ctx)).toMatchObject({ full: false, queued: 1 })
  })

  it('marks a title with no release failed, queues the next, and never tries it again', async () => {
    offered = [release('1080p', 4)]
    const unavailable = await addMovieFile({ video: 'h264_4k', preset: '4k' })
    const next = await addMovieFile({ age: 2 })

    expect(await backfillCopies(ctx)).toMatchObject({
      unavailable: 1,
      queued: 1,
    })
    expect(await backfillOf(unavailable.fileId)).toEqual({
      state: 'failed',
      reason: 'missing_copies',
    })
    expect(await takeQueuedMovie()).toBe(next.tmdbId)

    offered = [release('2160p', 20)]
    expect(await backfillCopies(ctx)).toMatchObject({
      unavailable: 0,
      queued: 0,
    })
    expect(await jobs()).toHaveLength(2)
  })

  it('keeps the one try of a title with no release while a source is down', async () => {
    await createSource(ctx.db, { manifestUrl: DOWN_SOURCE_URL, name: 'Down' })
    offered = [release('1080p', 4)]
    const missing = await addMovieFile({ video: 'h264_4k', preset: '4k' })
    const found = await addMovieFile({ age: 2 })

    expect(await backfillCopies(ctx)).toMatchObject({
      unavailable: 0,
      waiting: 1,
      queued: 1,
    })
    expect(await takeQueuedMovie()).toBe(found.tmdbId)
    expect((await backfillOf(missing.fileId))!.state).toBeNull()
  })

  it('fetches a title again for its copies only once, but takes ones replaced for another reason', async () => {
    await addMovieFile({
      values: { backfillState: 'done', backfillReason: 'missing_copies' },
    })
    const oldRule = await addMovieFile({
      age: 2,
      values: { backfillState: 'done', backfillReason: 'old_rule' },
    })
    const missingAudio = await addMovieFile({
      age: 3,
      values: { backfillState: 'done' },
    })

    expect((await backfillCopies(ctx)).queued).toBe(2)
    expect((await jobs()).map((job) => job.tmdbMovieId)).toEqual([
      oldRule.tmdbId,
      missingAudio.tmdbId,
    ])
    expect((await backfillCopies(ctx)).queued).toBe(0)
  })

  it('skips old-rule files, hand uploads, copies on their way, and titles that want none', async () => {
    const now = Date.now()
    const pendingUntil = (ms: number) => ({
      pendingCopyKinds: ['h264_720p' as const],
      pendingCopiesUntil: new Date(now + ms),
    })
    // An old-rule file or a hand upload.
    await addMovieFile({ values: { conversionRuleVersion: null } })
    await addMovieFile({ video: 'h264_480p' })
    await addMovieFile({
      values: { failedCopyKinds: ['h264_720p', 'h264_480p'] },
    })
    const busy = await addMovieFile()
    await ctx.db.insert(cinemaDownloadJobs).values({
      tmdbMovieId: busy.tmdbId,
      displayTitle: 'Busy',
      kind: 'upgrade',
      priority: 'low',
    })
    const pending = await addMovieFile({ values: pendingUntil(HOUR_MS) })
    expect(await backfillCopies(ctx)).toMatchObject({ queued: 0, waiting: 0 })

    // Past their deadline the copies are not coming, so the title wants them again.
    const later = () => new Date(now + 2 * HOUR_MS)
    expect((await backfillCopies(ctx, { now: later })).queued).toBe(1)
    expect(await takeQueuedMovie()).toBe(pending.tmdbId)
  })

  it('looks past one episode of a show with no release while a source is down', async () => {
    await createSource(ctx.db, { manifestUrl: DOWN_SOURCE_URL, name: 'Down' })
    offered = [release('1080p', 4)]
    const [missing, found] = await addShow(nextTmdbId++, 2)
    await addFile({ episodeId: missing! }, { video: 'h264_4k', preset: '4k' })
    await addFile({ episodeId: found! }, { age: 2 })

    expect(await backfillCopies(ctx)).toMatchObject({ waiting: 1, queued: 1 })
    expect(await jobs()).toMatchObject([{ episodeNumber: 2 }])
  })

  it('looks past a long show no source answers for, leaving it for a later pass', async () => {
    const showId = nextTmdbId++
    failing.add(imdbId(showId))
    const episodeIds = await addShow(showId, COPY_BACKFILL_BATCH_SIZE + 1)
    const fileIds = []
    for (const episodeId of episodeIds) {
      fileIds.push(await addFile({ episodeId }))
    }
    const movie = await addMovieFile({ age: 2 })

    expect(await backfillCopies(ctx)).toMatchObject({
      waiting: COPY_BACKFILL_SHOW_MISS_CAP,
      queued: 1,
    })
    expect(await takeQueuedMovie()).toBe(movie.tmdbId)
    for (const fileId of fileIds) {
      expect((await backfillOf(fileId))!.state).toBeNull()
    }
  })
})

describe('copy backfill worker registration', () => {
  it('shows on the Workers page', async () => {
    const defs = workerDefinitions(await loadModules())
    expect(defs.map((d) => d.id)).toContain(
      CINEMA_SOURCES_COPY_BACKFILL_WORKER_ID,
    )
  })
})
