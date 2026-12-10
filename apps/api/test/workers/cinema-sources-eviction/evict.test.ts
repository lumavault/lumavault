import { randomUUID } from 'node:crypto'
import { getPlayableMovieIdsByTmdbIds } from '#/data/cinema/movie/get-movie.js'
import { getReleaseHistoryForTarget } from '#/data/cinema/release-history/get-release-history.js'
import { recordReleaseSuccess } from '#/data/cinema/release-history/upsert-release-history.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { cinemaReleaseHistory } from '#/db/schemas/cinema/release-history.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import {
  cinemaEvictions,
  cinemaPlaybackEvents,
} from '#/db/schemas/cinema/storage.js'
import { iamObjectClaims, iamSharedLibraryCaps } from '#/db/schemas/iam.js'
import type { StorageGateway } from '#/lib/storage-gateway.js'
import {
  appDataHooks,
  loadModules,
  workerDefinitions,
  type ModuleContext,
} from '#/server/modules.js'
import { SYSTEM_ACTOR } from '#/services/audit/index.js'
import { setCinemaLibraryCap } from '#/services/quotas/index.js'
import {
  CINEMA_SOURCES_EVICTION_WORKER_ID,
  evictColdFiles,
} from '#/workers/cinema-sources-eviction/index.js'
import { auditDuring } from '#test/support/audit.js'
import { createTestContext } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const NOW = new Date('2026-06-01T12:00:00Z')
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const FILE_BYTES = 950n

let database: TestDatabase
let ctx: ModuleContext
let deletedObjects: string[]
let viewerId: string
let otherViewerId: string
let nextTmdbId = 1

function ago(ms: number): Date {
  return new Date(NOW.getTime() - ms)
}

/** Stores a downloaded file for the target, added daysAgo days before NOW. */
async function addFile(
  target: { movieId: string } | { episodeId: string },
  job:
    | { tmdbMovieId: number }
    | { tmdbSeriesId: number; seasonNumber: number; episodeNumber: number },
  daysAgo: number,
): Promise<string> {
  const objectId = `obj-${randomUUID()}`
  await ctx.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes: FILE_BYTES })
  const [file] = await ctx.db
    .insert(cinemaMediaFiles)
    .values({
      objectId,
      filename: 'video.mp4',
      container: 'mp4',
      addedAt: ago(daysAgo * DAY_MS),
      ...target,
    })
    .returning()
  await ctx.db.insert(cinemaDownloadJobs).values({
    ...job,
    displayTitle: 'Title',
    priority: 'medium',
    status: 'ready',
    mediaFileId: file!.id,
  })
  return file!.id
}

async function addMovie(title: string, daysAgo: number) {
  const tmdbId = nextTmdbId++
  const [movie] = await ctx.db
    .insert(cinemaMovies)
    .values({ tmdbId, title })
    .returning()
  const fileId = await addFile(
    { movieId: movie!.id },
    { tmdbMovieId: tmdbId },
    daysAgo,
  )
  return { movieId: movie!.id, tmdbId, fileId }
}

async function addProgress(movieId: string, daysAgo: number) {
  await ctx.db.insert(cinemaWatchProgress).values({
    userId: viewerId,
    movieId,
    positionMs: 60_000n,
    durationMs: 600_000n,
    updatedAt: ago(daysAgo * DAY_MS),
  })
}

// Older than the usage window, so it charges the requester without adding a request bonus.
async function addRequest(fileId: string, userId: string) {
  const [job] = await ctx.db
    .select({ id: cinemaDownloadJobs.id })
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.mediaFileId, fileId))
  await ctx.db.insert(cinemaRequests).values({
    userId,
    jobId: job!.id,
    priority: 'low',
    createdAt: ago(120 * DAY_MS),
  })
}

async function addPilot(daysAgo: number): Promise<string> {
  const [series] = await ctx.db
    .insert(cinemaSeries)
    .values({ tmdbId: nextTmdbId++, title: 'Pilot Show' })
    .returning()
  const [episode] = await ctx.db
    .insert(cinemaEpisodes)
    .values({
      seriesId: series!.id,
      tmdbId: nextTmdbId++,
      seasonNumber: 1,
      episodeNumber: 1,
      title: 'Pilot',
    })
    .returning()
  return addFile(
    { episodeId: episode!.id },
    { tmdbSeriesId: series!.tmdbId, seasonNumber: 1, episodeNumber: 1 },
    daysAgo,
  )
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  const gateway = {
    async delete(objectId: string) {
      deletedObjects.push(objectId)
    },
  } as unknown as StorageGateway
  ctx = createTestContext(database, {
    gateway,
    apps: appDataHooks(await loadModules()),
  })
  viewerId = randomUUID()
  otherViewerId = randomUUID()
  await ctx.db.insert(user).values([
    { id: viewerId, name: 'Viewer', email: `${viewerId}@example.com` },
    { id: otherViewerId, name: 'Other', email: `${otherViewerId}@example.com` },
  ])
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  deletedObjects = []
  await ctx.db.delete(cinemaReleaseHistory)
  await ctx.db.delete(cinemaEvictions)
  await ctx.db.delete(cinemaPlaybackEvents)
  await ctx.db.delete(cinemaWatchProgress)
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(iamObjectClaims)
  await ctx.db.delete(iamSharedLibraryCaps)
})

describe('evictColdFiles', () => {
  it('frees a library over 90% of its cap down to under 80%, lowest keep score first', async () => {
    // Partly watched last week, so its bonus keeps it even though it is the oldest.
    const protectedMovie = await addMovie('Protected', 120)
    await addProgress(protectedMovie.movieId, 7)

    // The coldest evictable file is an episode, the next a movie someone stopped long ago.
    const [series] = await ctx.db
      .insert(cinemaSeries)
      .values({ tmdbId: nextTmdbId++, title: 'Show' })
      .returning()
    const [episode] = await ctx.db
      .insert(cinemaEpisodes)
      .values({
        seriesId: series!.id,
        tmdbId: nextTmdbId++,
        seasonNumber: 1,
        episodeNumber: 2,
        title: 'Second',
      })
      .returning()
    await addFile(
      { episodeId: episode!.id },
      { tmdbSeriesId: series!.tmdbId, seasonNumber: 1, episodeNumber: 2 },
      100,
    )
    const abandoned = await addMovie('Abandoned', 90)
    await addProgress(abandoned.movieId, 30)
    const cold = await addMovie('Cold', 80)
    const kept = []
    for (let i = 0; i < 7; i++) {
      kept.push(await addMovie(`Warm ${i}`, 60 - i))
    }

    // 11 files of 950 bytes: 10450 of 10000 is over 90%. Under 80% means 3 must go.
    await setCinemaLibraryCap(ctx, 10_000n, SYSTEM_ACTOR)
    const summary = await evictColdFiles(ctx, { now: () => NOW })

    expect(summary).toEqual({
      capBytes: 10_000n,
      usedBytesBefore: 10_450n,
      usedBytesAfter: 7_600n,
      evicted: 3,
      freedBytes: 2_850n,
      skipped: 0,
      failed: 0,
    })
    expect(deletedObjects).toHaveLength(3)

    const evictions = await ctx.db
      .select()
      .from(cinemaEvictions)
      .orderBy(asc(cinemaEvictions.lastActivityAt))
    // Cold files with no bonus score only their last activity, so no factors are recorded.
    for (const e of evictions) {
      expect(e.keepScore).toBeGreaterThan(0)
      expect(e.factors).toEqual([])
    }
    expect(
      evictions.map((e) => ({
        title: e.displayTitle,
        size: e.sizeBytes,
        lastActivityAt: e.lastActivityAt,
      })),
    ).toEqual([
      {
        title: 'Show S01E02',
        size: FILE_BYTES,
        lastActivityAt: ago(100 * DAY_MS),
      },
      {
        title: 'Abandoned',
        size: FILE_BYTES,
        lastActivityAt: ago(90 * DAY_MS),
      },
      { title: 'Cold', size: FILE_BYTES, lastActivityAt: ago(80 * DAY_MS) },
    ])

    // Evicted titles leave the library, so they can be requested again, and keep their
    // catalog entries and watch progress.
    const playable = await getPlayableMovieIdsByTmdbIds(ctx.db, [
      abandoned.tmdbId,
      cold.tmdbId,
      protectedMovie.tmdbId,
      kept[0]!.tmdbId,
    ])
    expect([...playable.keys()].sort()).toEqual(
      [protectedMovie.tmdbId, kept[0]!.tmdbId].sort(),
    )
    expect(await ctx.db.select().from(cinemaMovies)).toHaveLength(10)
    expect(await ctx.db.select().from(cinemaEpisodes)).toHaveLength(1)
    const progress = await ctx.db.select().from(cinemaWatchProgress)
    expect(progress.map((p) => p.movieId).sort()).toEqual(
      [protectedMovie.movieId, abandoned.movieId].sort(),
    )

    // Back under 90%, the next pass does nothing.
    const again = await evictColdFiles(ctx, { now: () => NOW })
    expect(again.evicted).toBe(0)
  })

  it("evicts a cold file of the viewer over their fair share before the other viewer's equally cold one", async () => {
    const mine = []
    for (let i = 0; i < 3; i++) {
      const movie = await addMovie(`Mine ${i}`, 60)
      await addRequest(movie.fileId, viewerId)
      mine.push(movie)
    }
    const theirs = await addMovie('Theirs', 60)
    await addRequest(theirs.fileId, otherViewerId)

    // 4 files of 950 bytes: 3800 of 4000 is over 90%. Under 80% means 1 must go.
    await setCinemaLibraryCap(ctx, 4_000n, SYSTEM_ACTOR)
    const summary = await evictColdFiles(ctx, { now: () => NOW })
    expect(summary.evicted).toBe(1)

    const [eviction] = await ctx.db.select().from(cinemaEvictions)
    expect(mine.map((m) => m.movieId)).toContain(eviction!.movieId)
    expect(eviction!.factors!.map((f) => f.kind)).toEqual(['fair_share'])
    expect(eviction!.factors![0]!.value).toBeLessThan(0)
  })

  it('does nothing at 90% of the cap or below', async () => {
    for (let i = 0; i < 9; i++) {
      await addMovie(`Movie ${i}`, 60)
    }
    await setCinemaLibraryCap(ctx, 9_500n, SYSTEM_ACTOR)
    const summary = await evictColdFiles(ctx, { now: () => NOW })
    expect(summary.usedBytesBefore).toBe(8_550n)
    expect(summary.evicted).toBe(0)
    expect(deletedObjects).toEqual([])
  })

  it('audits each eviction with who started the pass, or the server', async () => {
    const first = await addMovie('First Cold', 90)
    const second = await addMovie('Second Cold', 60)
    // 1900 of 2000 is over 90%; evicting one file brings it under 80%.
    await setCinemaLibraryCap(ctx, 2_000n, SYSTEM_ACTOR)
    const actor = {
      actorUserId: viewerId,
      actorEmail: 'admin@example.com',
      ip: '10.0.0.2',
      userAgent: 'test',
    }
    const manual = await auditDuring(ctx.db, 'cinema.media_file_evict', () =>
      evictColdFiles(ctx, { now: () => NOW, actor }),
    )
    const [eviction] = await ctx.db.select().from(cinemaEvictions)
    expect(manual).toEqual([
      expect.objectContaining({
        ...actor,
        targetType: 'media_file',
        targetId: first.fileId,
        before: { displayTitle: 'First Cold', sizeBytes: '950' },
        after: { evictionId: eviction!.id },
      }),
    ])

    await setCinemaLibraryCap(ctx, 1_000n, SYSTEM_ACTOR)
    const scheduled = await auditDuring(ctx.db, 'cinema.media_file_evict', () =>
      evictColdFiles(ctx, { now: () => NOW }),
    )
    expect(scheduled).toEqual([
      expect.objectContaining({
        actorUserId: null,
        actorEmail: null,
        targetId: second.fileId,
      }),
    ])
  })

  it('does nothing with no cap set, and says so on the Workers page', async () => {
    for (let i = 0; i < 3; i++) {
      await addMovie(`Movie ${i}`, 60)
    }
    const summary = await evictColdFiles(ctx, { now: () => NOW })
    expect(summary.capBytes).toBeNull()
    expect(summary.evicted).toBe(0)

    const worker = workerDefinitions(await loadModules()).find(
      (w) => w.id === CINEMA_SOURCES_EVICTION_WORKER_ID,
    )
    expect(worker?.schedule).toBe('Every 5 minutes')
    expect(
      await worker!.run(ctx, {
        ignoreGracePeriod: false,
        allowLargeSweep: false,
        actor: SYSTEM_ACTOR,
        trigger: 'manual',
      }),
    ).toBe('No cap set')
    expect(deletedObjects).toEqual([])
    expect(await ctx.db.select().from(cinemaEvictions)).toEqual([])
  })

  it('never evicts a file played 2 hours ago or one with an active job, and stops without error', async () => {
    const played = await addMovie('Playing', 60)
    await ctx.db.insert(cinemaPlaybackEvents).values({
      userId: viewerId,
      movieId: played.movieId,
      mediaFileId: played.fileId,
      kind: 'playback',
      createdAt: ago(2 * HOUR_MS),
    })
    const busy = await addMovie('Busy', 120)
    await ctx.db.insert(cinemaDownloadJobs).values({
      tmdbMovieId: busy.tmdbId,
      displayTitle: 'Busy',
      priority: 'low',
      status: 'queued',
    })
    await addMovie('Cold', 60)
    await addPilot(60)

    // Far over the cap, so only the hard blocks keep anything.
    await setCinemaLibraryCap(ctx, 1_000n, SYSTEM_ACTOR)
    const errors: unknown[] = []
    const summary = await evictColdFiles(ctx, {
      now: () => NOW,
      onError: (err) => errors.push(err),
    })

    expect(errors).toEqual([])
    expect(summary).toMatchObject({
      usedBytesBefore: 3_800n,
      usedBytesAfter: 1_900n,
      evicted: 2,
      skipped: 0,
      failed: 0,
    })
    const remaining = await ctx.db
      .select({ id: cinemaMediaFiles.id })
      .from(cinemaMediaFiles)
    expect(remaining.map((r) => r.id).sort()).toEqual(
      [played.fileId, busy.fileId].sort(),
    )

    // The cold movie goes before the equally cold pilot, whose bonus is recorded.
    const evictions = await ctx.db
      .select()
      .from(cinemaEvictions)
      .orderBy(asc(cinemaEvictions.keepScore))
    expect(evictions.map((e) => e.displayTitle)).toEqual([
      'Cold',
      'Pilot Show S01E01',
    ])
    expect(evictions[1]!.factors).toEqual([
      { kind: 'pilot', value: expect.any(Number) },
    ])

    // The next pass finds only hard-blocked files and does nothing.
    const again = await evictColdFiles(ctx, { now: () => NOW })
    expect(again).toMatchObject({ evicted: 0, skipped: 0, failed: 0 })
  })

  it('keeps release_history rows after evicting a movie media file', async () => {
    const cold = await addMovie('Cold History', 60)
    await recordReleaseSuccess(ctx.db, {
      target: { kind: 'movie', tmdbMovieId: cold.tmdbId },
      infoHash: 'a'.repeat(40),
      matchedPreset: '1080p',
      releaseGroup: 'FLUX',
      now: NOW,
    })

    await setCinemaLibraryCap(ctx, 100n, SYSTEM_ACTOR)
    const summary = await evictColdFiles(ctx, { now: () => NOW })
    expect(summary.evicted).toBe(1)

    const remainingFiles = await ctx.db
      .select({ id: cinemaMediaFiles.id })
      .from(cinemaMediaFiles)
    expect(remainingFiles).toEqual([])

    const history = await getReleaseHistoryForTarget(ctx.db, {
      kind: 'movie',
      tmdbMovieId: cold.tmdbId,
    })
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({
      tmdbMovieId: cold.tmdbId,
      infoHash: 'a'.repeat(40),
      status: 'good',
      matchedPreset: '1080p',
      releaseGroup: 'FLUX',
    })
  })
})
