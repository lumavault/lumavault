import { randomUUID } from 'node:crypto'
import { createSource } from '#/data/cinema/source/create-source.js'
import { createTitleAudioIfNone } from '#/data/cinema/title-audio/create-title-audio.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import { cinemaQualitySettings } from '#/db/schemas/cinema/quality.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import type { AddonCandidate, AddonClient } from '#/lib/addons/index.js'
import { createTmdbClient } from '#/lib/tmdb/index.js'
import {
  appDataHooks,
  loadModules,
  workerDefinitions,
  type ModuleContext,
} from '#/server/modules.js'
import { CONVERSION_RULE_VERSION } from '#/services/cinema-sources/index.js'
import {
  CINEMA_SOURCES_REDOWNLOAD_WORKER_ID,
  REDOWNLOAD_ACTIVE_CAP,
  REDOWNLOAD_BATCH_SIZE,
  REDOWNLOAD_SHOW_CAP,
  redownloadOldFiles,
} from '#/workers/cinema-sources-redownload/index.js'
import { createTestContext } from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const HOUR_MS = 60 * 60 * 1000
const MANIFEST_URL = 'https://alpha.example/manifest.json'
const DOWN_SOURCE_URL = 'https://down.example/manifest.json'
// Two hours, so sizes below land inside the 4K and 1080p bands.
const DURATION_MS = 2n * BigInt(HOUR_MS)
const GIB = 1024 ** 3

let database: TestDatabase
let ctx: ModuleContext
let offered: AddonCandidate[]
// IMDb IDs whose source lookup fails.
let failing: Set<string>
let nextTmdbId = 1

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

const releases = {
  web4k: () => candidate('movie-4k-web'),
  web1080p: () =>
    candidate('movie-1080p', { resolution: '1080p', sizeBytes: 4 * GIB }),
}

async function storeObject(): Promise<string> {
  const objectId = `obj-${randomUUID()}`
  await ctx.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes: 1000n })
  return objectId
}

interface FileOptions {
  /** Null for a file with no probed quality. */
  preset?: '1080p' | '4k' | null
  /** No download job made the file. */
  jobless?: boolean
  ruleVersion?: number | null
  hls?: boolean
  matched?: boolean
  /** The title's saved main audio language. */
  audioLanguage?: string
}

/** Stores a movie with one file, by default a 1080p download from before rule versions. */
async function addMovieFile(options: FileOptions = {}) {
  const tmdbId = nextTmdbId++
  const [movie] = await ctx.db
    .insert(cinemaMovies)
    .values({ tmdbId, title: `Movie ${tmdbId}` })
    .returning()
  const preset = options.preset === undefined ? '1080p' : options.preset
  const [file] = await ctx.db
    .insert(cinemaMediaFiles)
    .values({
      objectId: await storeObject(),
      filename: 'video.mp4',
      container: 'mp4',
      movieId: options.matched === false ? null : movie!.id,
      conversionRuleVersion: options.ruleVersion ?? null,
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
  if (options.hls) {
    await ctx.db
      .insert(cinemaVideoVariants)
      .values({ mediaFileId: file!.id, objectId: await storeObject() })
  }
  if (!options.jobless) {
    await ctx.db.insert(cinemaDownloadJobs).values({
      tmdbMovieId: tmdbId,
      displayTitle: `Movie ${tmdbId}`,
      priority: 'medium',
      status: 'ready',
      mediaFileId: file!.id,
      // The job's own language is not what a re-download asks for.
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

/** Stores a show with one old 1080p download per episode. Returns its TMDB ID. */
async function addShow(episodes: number): Promise<number> {
  const tmdbId = nextTmdbId++
  const [series] = await ctx.db
    .insert(cinemaSeries)
    .values({ tmdbId, title: `Show ${tmdbId}` })
    .returning()
  for (let episodeNumber = 1; episodeNumber <= episodes; episodeNumber++) {
    const [episode] = await ctx.db
      .insert(cinemaEpisodes)
      .values({
        seriesId: series!.id,
        tmdbId: nextTmdbId++,
        seasonNumber: 1,
        episodeNumber,
        title: `Episode ${episodeNumber}`,
      })
      .returning()
    const [file] = await ctx.db
      .insert(cinemaMediaFiles)
      .values({
        objectId: await storeObject(),
        filename: 'video.mp4',
        container: 'mp4',
        episodeId: episode!.id,
        height: 1080,
        videoCodec: 'h264',
        durationMs: DURATION_MS,
        matchedPreset: '1080p',
      })
      .returning()
    await ctx.db.insert(cinemaDownloadJobs).values({
      tmdbSeriesId: tmdbId,
      seasonNumber: 1,
      episodeNumber,
      displayTitle: `Show ${tmdbId}`,
      priority: 'medium',
      status: 'ready',
      mediaFileId: file!.id,
    })
  }
  return tmdbId
}

/** The episodes of a show whose re-download is queued, in order. */
async function queuedEpisodes(tmdbSeriesId: number) {
  const rows = await ctx.db
    .select()
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.tmdbSeriesId, tmdbSeriesId))
  return rows
    .filter((r) => r.kind === 'redownload' && r.status === 'queued')
    .map((r) => r.episodeNumber!)
    .sort((a, b) => a - b)
}

async function redownloadsFor(tmdbId: number) {
  return ctx.db
    .select()
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.tmdbMovieId, tmdbId))
    .then((rows) => rows.filter((r) => r.kind === 'redownload'))
}

async function fileRow(fileId: string) {
  const [row] = await ctx.db
    .select()
    .from(cinemaMediaFiles)
    .where(eq(cinemaMediaFiles.id, fileId))
  return row
}

beforeAll(async () => {
  database = await createTestDatabase()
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
    async getSeriesImdbId(id: number) {
      return `tt${String(id).padStart(7, '0')}`
    },
    async getSeries(id: number) {
      return {
        tmdbId: id,
        title: `Show ${id}`,
        overview: '',
        firstAirYear: 2020,
        status: null,
        nextEpisodeToAir: null,
        posterPath: null,
        backdropPath: null,
        originalLanguage: null,
        seasons: [],
      }
    },
    async getSeriesOriginalLanguage() {
      return 'en'
    },
  }
  ctx = createTestContext(database, {
    tmdb,
    addons: fakeAddons,
    apps: appDataHooks(await loadModules()),
  })
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  offered = [releases.web1080p(), releases.web4k()]
  failing = new Set()
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaVideoVariants)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(iamObjectClaims)
  await ctx.db.delete(cinemaQualitySettings)
  await ctx.db.delete(cinemaSources)
  await createSource(ctx.db, { manifestUrl: MANIFEST_URL, name: 'Alpha' })
})

describe('redownloadOldFiles', () => {
  it('queues old files, HLS ones included, and never a file with the current rule', async () => {
    const unversioned = await addMovieFile({ audioLanguage: 'hi' })
    const hls = await addMovieFile({ hls: true })
    const current = await addMovieFile({ ruleVersion: CONVERSION_RULE_VERSION })

    const summary = await redownloadOldFiles(ctx)

    expect(summary).toMatchObject({ queued: 2, unavailable: 0, errors: 0 })
    for (const file of [unversioned, hls]) {
      const jobs = await redownloadsFor(file.tmdbId)
      expect(jobs).toHaveLength(1)
      expect(jobs[0]).toMatchObject({
        status: 'queued',
        priority: 'low',
        mode: 'when_ready',
        whenAudioMissing: 'stop',
      })
      // Both releases reach the stored 1080p; ranking prefers the one at it.
      expect(jobs[0]!.candidates!.map((c) => c.streamTitle)).toEqual([
        'movie-1080p',
        'movie-4k-web',
      ])
      expect(await fileRow(file.fileId)).toMatchObject({
        backfillState: 'queued',
        backfillReason: 'old_rule',
      })
    }
    // The re-download asks for the title's saved audio, else its original language.
    expect((await redownloadsFor(unversioned.tmdbId))[0]).toMatchObject({
      audioLanguage: 'hi',
      requestedAudioLanguage: 'hi',
    })
    expect((await redownloadsFor(hls.tmdbId))[0]).toMatchObject({
      audioLanguage: null,
      originalLanguage: 'en',
    })
    expect(await redownloadsFor(current.tmdbId)).toHaveLength(0)
    expect((await fileRow(current.fileId))!.backfillState).toBeNull()

    // Once the rule moves on, a file made by the one before is old too.
    const again = await redownloadOldFiles(ctx, {
      ruleVersion: CONVERSION_RULE_VERSION + 1,
    })
    expect(again.queued).toBe(1)
    expect(await redownloadsFor(current.tmdbId)).toHaveLength(1)
  })

  it('queues a re-downloaded file again once the rule moves on, but never a failed one', async () => {
    const done = await addMovieFile({ ruleVersion: CONVERSION_RULE_VERSION })
    const failed = await addMovieFile()
    await ctx.db
      .update(cinemaMediaFiles)
      .set({ backfillState: 'done' })
      .where(eq(cinemaMediaFiles.id, done.fileId))
    await ctx.db
      .update(cinemaMediaFiles)
      .set({ backfillState: 'failed', backfillReason: 'old_rule' })
      .where(eq(cinemaMediaFiles.id, failed.fileId))

    expect((await redownloadOldFiles(ctx)).queued).toBe(0)
    const bumped = await redownloadOldFiles(ctx, {
      ruleVersion: CONVERSION_RULE_VERSION + 1,
    })

    expect(bumped.queued).toBe(1)
    expect(await redownloadsFor(done.tmdbId)).toHaveLength(1)
    expect(await redownloadsFor(failed.tmdbId)).toHaveLength(0)
  })

  it('takes a file that failed only for its copies once the rule moves on', async () => {
    const file = await addMovieFile({ ruleVersion: CONVERSION_RULE_VERSION })
    await ctx.db
      .update(cinemaMediaFiles)
      .set({ backfillState: 'failed', backfillReason: 'missing_copies' })
      .where(eq(cinemaMediaFiles.id, file.fileId))

    expect((await redownloadOldFiles(ctx)).queued).toBe(0)
    const bumped = await redownloadOldFiles(ctx, {
      ruleVersion: CONVERSION_RULE_VERSION + 1,
    })

    expect(bumped.queued).toBe(1)
    expect(await fileRow(file.fileId)).toMatchObject({
      backfillState: 'queued',
      backfillReason: 'old_rule',
    })
  })

  it('ends the job Unavailable and marks the file failed when no release reaches its preset', async () => {
    offered = [releases.web1080p()]
    const file = await addMovieFile({ preset: '4k' })

    const summary = await redownloadOldFiles(ctx)

    expect(summary).toMatchObject({ queued: 0, unavailable: 1 })
    const [job] = await redownloadsFor(file.tmdbId)
    expect(job).toMatchObject({
      status: 'unavailable',
      error: "No release reaches the stored copy's 4K quality.",
    })
    // The file stays, still playable, and is never queued again.
    expect(await fileRow(file.fileId)).toMatchObject({
      id: file.fileId,
      backfillState: 'failed',
    })
    offered = [releases.web4k()]
    expect((await redownloadOldFiles(ctx)).queued).toBe(0)
    expect(await redownloadsFor(file.tmdbId)).toHaveLength(1)
  })

  it('takes a release small for the stored quality only after the full-size ones', async () => {
    // 5 GiB per hour of the stored copy, under the full size of a 4K encode.
    const small = candidate('movie-4k-small', {
      sizeBytes: 10 * GIB,
      seeders: 900,
    })
    offered = [small]
    const alone = await addMovieFile({ preset: '4k' })
    expect(await redownloadOldFiles(ctx)).toMatchObject({ queued: 1 })
    const [lastResort] = await redownloadsFor(alone.tmdbId)
    expect(lastResort!.candidates!.map((c) => c.streamTitle)).toEqual([
      'movie-4k-small',
    ])

    offered = [small, releases.web4k()]
    const both = await addMovieFile({ preset: '4k' })
    expect(await redownloadOldFiles(ctx)).toMatchObject({ queued: 1 })
    const [job] = await redownloadsFor(both.tmdbId)
    expect(job!.candidates!.map((c) => c.streamTitle)).toEqual([
      'movie-4k-web',
      'movie-4k-small',
    ])
  })

  it('leaves a file with no release at its preset for later while a source is down', async () => {
    await createSource(ctx.db, { manifestUrl: DOWN_SOURCE_URL, name: 'Down' })
    offered = [releases.web1080p()]
    const file = await addMovieFile({ preset: '4k' })

    expect(await redownloadOldFiles(ctx)).toMatchObject({
      unavailable: 0,
      waiting: 1,
    })
    expect(await redownloadsFor(file.tmdbId)).toHaveLength(0)
    expect((await fileRow(file.fileId))!.backfillState).toBeNull()
  })

  it('aims an upgraded file at the preset it was upgraded to, not the one first asked for', async () => {
    const file = await addMovieFile({ preset: '4k' })
    // A Download request at 1080p made the title; a later upgrade stored the 4K copy.
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ kind: 'upgrade', priority: 'low' })
      .where(eq(cinemaDownloadJobs.mediaFileId, file.fileId))

    await redownloadOldFiles(ctx)

    const [job] = await redownloadsFor(file.tmdbId)
    expect(job!.status).toBe('queued')
    expect(job!.candidates!.map((c) => c.streamTitle)).toEqual(['movie-4k-web'])
  })

  it('aims a file with no probed quality at the upgrade preset', async () => {
    const file = await addMovieFile({ preset: null })

    await redownloadOldFiles(ctx)

    const [job] = await redownloadsFor(file.tmdbId)
    expect(job!.candidates!.map((c) => c.streamTitle)).toEqual(['movie-4k-web'])
    // With no language asked for, the downloader still checks for the original one.
    expect(job).toMatchObject({
      requestedAudioLanguage: null,
      originalLanguage: 'en',
    })
  })

  it('leaves files with no download job alone', async () => {
    const file = await addMovieFile({ jobless: true })

    expect((await redownloadOldFiles(ctx)).queued).toBe(0)
    expect(await redownloadsFor(file.tmdbId)).toHaveLength(0)
    expect((await fileRow(file.fileId))!.backfillState).toBeNull()
  })

  it('skips unmatched files and titles with an active job', async () => {
    const unmatched = await addMovieFile({ matched: false })
    const busy = await addMovieFile()
    await ctx.db.insert(cinemaDownloadJobs).values({
      tmdbMovieId: busy.tmdbId,
      displayTitle: 'Busy',
      kind: 'upgrade',
      priority: 'low',
    })

    expect((await redownloadOldFiles(ctx)).queued).toBe(0)
    expect((await fileRow(unmatched.fileId))!.backfillState).toBeNull()
    expect((await fileRow(busy.fileId))!.backfillState).toBeNull()
  })

  it(`keeps at most ${REDOWNLOAD_ACTIVE_CAP} re-downloads queued or running`, async () => {
    const files = []
    for (let i = 0; i < REDOWNLOAD_ACTIVE_CAP + 2; i++) {
      files.push(await addMovieFile())
    }

    expect((await redownloadOldFiles(ctx)).queued).toBe(REDOWNLOAD_ACTIVE_CAP)
    expect((await redownloadOldFiles(ctx)).queued).toBe(0)

    // A finished re-download frees a place.
    const [first] = await redownloadsFor(files[0]!.tmdbId)
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'ready' })
      .where(eq(cinemaDownloadJobs.id, first!.id))
    expect((await redownloadOldFiles(ctx)).queued).toBe(1)
  })

  it(`queues at most ${REDOWNLOAD_SHOW_CAP} episodes of a show, then the titles behind it`, async () => {
    // More old episodes than one pass looks at, all older than the movies.
    const show = await addShow(REDOWNLOAD_BATCH_SIZE + 1)
    const movies = []
    for (let i = 0; i < REDOWNLOAD_ACTIVE_CAP - REDOWNLOAD_SHOW_CAP; i++) {
      movies.push(await addMovieFile())
    }

    expect((await redownloadOldFiles(ctx)).queued).toBe(REDOWNLOAD_ACTIVE_CAP)
    expect(await queuedEpisodes(show)).toEqual([1, 2])
    for (const movie of movies) {
      expect(await redownloadsFor(movie.tmdbId)).toHaveLength(1)
    }

    // A finished movie frees a place the full show cannot take.
    const [done] = await redownloadsFor(movies[0]!.tmdbId)
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'ready' })
      .where(eq(cinemaDownloadJobs.id, done!.id))
    expect((await redownloadOldFiles(ctx)).queued).toBe(0)

    // A finished episode lets the show's next one in.
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'ready' })
      .where(
        and(
          eq(cinemaDownloadJobs.kind, 'redownload'),
          eq(cinemaDownloadJobs.tmdbSeriesId, show),
          eq(cinemaDownloadJobs.episodeNumber, 1),
        ),
      )
    expect((await redownloadOldFiles(ctx)).queued).toBe(1)
    expect(await queuedEpisodes(show)).toEqual([2, 3])
  })

  it('looks past a long show no source answers for', async () => {
    const show = await addShow(REDOWNLOAD_BATCH_SIZE + 1)
    failing.add(`tt${String(show).padStart(7, '0')}`)
    const movie = await addMovieFile()

    expect((await redownloadOldFiles(ctx)).queued).toBe(1)
    expect(await queuedEpisodes(show)).toEqual([])
    expect(await redownloadsFor(movie.tmdbId)).toHaveLength(1)
  })

  it('looks past old files no source answers for', async () => {
    const stuck = []
    for (let i = 0; i < REDOWNLOAD_ACTIVE_CAP; i++) {
      const file = await addMovieFile()
      failing.add(`tt${String(file.tmdbId).padStart(7, '0')}`)
      stuck.push(file)
    }
    const next = await addMovieFile()

    const summary = await redownloadOldFiles(ctx)

    expect(summary).toMatchObject({ queued: 1, waiting: REDOWNLOAD_ACTIVE_CAP })
    expect(await redownloadsFor(next.tmdbId)).toHaveLength(1)
    for (const file of stuck) {
      expect((await fileRow(file.fileId))!.backfillState).toBeNull()
    }
  })

  it('marks a file failed once its re-download is cancelled, and never queues it again', async () => {
    const file = await addMovieFile()
    await redownloadOldFiles(ctx)
    const [job] = await redownloadsFor(file.tmdbId)
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'cancelled' })
      .where(eq(cinemaDownloadJobs.id, job!.id))

    const summary = await redownloadOldFiles(ctx)

    expect(summary).toMatchObject({ failed: 1, queued: 0 })
    expect((await fileRow(file.fileId))!.backfillState).toBe('failed')
    expect(await redownloadsFor(file.tmdbId)).toHaveLength(1)
  })
})

describe('re-download worker registration', () => {
  it('shows on the Workers page', async () => {
    const defs = workerDefinitions(await loadModules())
    expect(defs.map((d) => d.id)).toContain(CINEMA_SOURCES_REDOWNLOAD_WORKER_ID)
  })
})
