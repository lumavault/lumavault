import { randomUUID } from 'node:crypto'
import { getEvictionFiles } from '#/data/cinema/eviction/get-eviction-files.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaSubtitleTracks,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import { cinemaPlaybackEvents } from '#/db/schemas/cinema/storage.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import {
  evictionProtection,
  rankEvictionCandidates,
} from '#/workers/cinema-sources-eviction/index.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const NOW = new Date('2026-06-01T12:00:00Z')
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

let database: TestDatabase
let nextTmdbId = 1
let viewerId: string

function ago(ms: number): Date {
  return new Date(NOW.getTime() - ms)
}

async function claim(bytes: bigint): Promise<string> {
  const objectId = `obj-${randomUUID()}`
  await database.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes })
  return objectId
}

interface FileOptions {
  addedAt: Date
  bytes?: bigint
  // False makes a hand upload: no job points at the file.
  downloaded?: boolean
}

async function addFile(
  target: { movieId: string } | { episodeId: string },
  tmdb:
    | { tmdbMovieId: number }
    | { tmdbSeriesId: number; seasonNumber: number; episodeNumber: number },
  options: FileOptions,
): Promise<string> {
  const objectId = await claim(options.bytes ?? 1000n)
  const [file] = await database.db
    .insert(cinemaMediaFiles)
    .values({
      objectId,
      filename: 'video.mp4',
      container: 'mp4',
      addedAt: options.addedAt,
      ...target,
    })
    .returning()
  if (options.downloaded !== false) {
    await database.db.insert(cinemaDownloadJobs).values({
      ...tmdb,
      displayTitle: 'Title',
      priority: 'medium',
      status: 'ready',
      mediaFileId: file!.id,
    })
  }
  return file!.id
}

async function addMovie(options: FileOptions) {
  const tmdbMovieId = nextTmdbId++
  const [movie] = await database.db
    .insert(cinemaMovies)
    .values({ tmdbId: tmdbMovieId, title: 'Movie' })
    .returning()
  const fileId = await addFile({ movieId: movie!.id }, { tmdbMovieId }, options)
  return { movieId: movie!.id, tmdbMovieId, fileId }
}

async function addSeries() {
  const [series] = await database.db
    .insert(cinemaSeries)
    .values({ tmdbId: nextTmdbId++, title: 'Series' })
    .returning()
  return series!
}

async function addEpisode(
  series: { id: string; tmdbId: number },
  seasonNumber: number,
  episodeNumber: number,
  options: FileOptions,
) {
  const [episode] = await database.db
    .insert(cinemaEpisodes)
    .values({
      seriesId: series.id,
      tmdbId: nextTmdbId++,
      seasonNumber,
      episodeNumber,
      title: `S${seasonNumber}E${episodeNumber}`,
    })
    .returning()
  const fileId = await addFile(
    { episodeId: episode!.id },
    { tmdbSeriesId: series.tmdbId, seasonNumber, episodeNumber },
    options,
  )
  return { episodeId: episode!.id, fileId }
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  viewerId = randomUUID()
  await database.db
    .insert(user)
    .values({ id: viewerId, name: 'Viewer', email: `${viewerId}@example.com` })
})

afterAll(async () => {
  await database?.drop()
})

describe('rankEvictionCandidates', () => {
  it('leaves out every protected file and lists the rest coldest first', async () => {
    const old = { addedAt: ago(60 * DAY_MS) }

    // Protected files.
    const played = await addMovie(old)
    await database.db.insert(cinemaPlaybackEvents).values({
      userId: viewerId,
      movieId: played.movieId,
      mediaFileId: played.fileId,
      kind: 'playback',
      createdAt: ago(2 * HOUR_MS),
    })
    const partlyWatched = await addMovie(old)
    await database.db.insert(cinemaWatchProgress).values({
      userId: viewerId,
      movieId: partlyWatched.movieId,
      positionMs: 60_000n,
      durationMs: 600_000n,
      updatedAt: ago(7 * DAY_MS),
    })
    const recentlyAdded = await addMovie({ addedAt: ago(DAY_MS) })
    const handUpload = await addMovie({ ...old, downloaded: false })
    const busy = await addMovie(old)
    await database.db.insert(cinemaDownloadJobs).values({
      tmdbMovieId: busy.tmdbMovieId,
      displayTitle: 'Busy',
      priority: 'low',
      status: 'queued',
    })

    const series = await addSeries()
    const pilot = await addEpisode(series, 1, 1, old)
    const watched = await addEpisode(series, 1, 2, {
      addedAt: ago(40 * DAY_MS),
    })
    await database.db.insert(cinemaWatchProgress).values({
      userId: viewerId,
      episodeId: watched.episodeId,
      positionMs: 600_000n,
      durationMs: 600_000n,
      finished: true,
      updatedAt: ago(DAY_MS),
    })
    const nextUp = await addEpisode(series, 1, 3, old)

    // A series with specials and no season 1: season 2 holds the pilot, specials never do.
    const laterSeries = await addSeries()
    const special = await addEpisode(laterSeries, 0, 1, {
      addedAt: ago(50 * DAY_MS),
    })
    const laterPilot = await addEpisode(laterSeries, 2, 1, old)

    // Evictable files.
    const oldest = await addMovie({ addedAt: ago(90 * DAY_MS) })
    const subtitleObject = await claim(100n)
    await database.db.insert(cinemaSubtitleTracks).values({
      mediaFileId: oldest.fileId,
      objectId: subtitleObject,
    })
    const tiedLarge = await addMovie({ ...old, bytes: 5000n })
    const tiedSmall = await addMovie({ ...old, bytes: 10n })
    const playedLongAgo = await addMovie({ addedAt: ago(100 * DAY_MS) })
    await database.db.insert(cinemaPlaybackEvents).values({
      userId: viewerId,
      movieId: playedLongAgo.movieId,
      mediaFileId: playedLongAgo.fileId,
      kind: 'offline_download',
      createdAt: ago(20 * DAY_MS),
    })
    const staleProgress = await addMovie(old)
    await database.db.insert(cinemaWatchProgress).values({
      userId: viewerId,
      movieId: staleProgress.movieId,
      positionMs: 60_000n,
      durationMs: 600_000n,
      updatedAt: ago(30 * DAY_MS),
    })

    const files = await getEvictionFiles(database.db)
    const ranked = rankEvictionCandidates(files, NOW)

    expect(ranked.map((c) => c.file.mediaFileId)).toEqual([
      oldest.fileId,
      tiedLarge.fileId,
      staleProgress.fileId,
      tiedSmall.fileId,
      special.fileId,
      watched.fileId,
      playedLongAgo.fileId,
    ])
    expect(ranked[0]!.sizeBytes).toBe(1100n)
    expect(ranked.at(-1)!.lastActivityAt).toEqual(ago(20 * DAY_MS))

    const protectionOf = (fileId: string) =>
      evictionProtection(
        files.find((f) => f.mediaFileId === fileId)!,
        NOW,
      )
    expect(protectionOf(played.fileId)).toBe('recently_played')
    expect(protectionOf(partlyWatched.fileId)).toBe('partly_watched')
    expect(protectionOf(recentlyAdded.fileId)).toBe('recently_added')
    expect(protectionOf(handUpload.fileId)).toBe('hand_upload')
    expect(protectionOf(busy.fileId)).toBe('active_job')
    expect(protectionOf(pilot.fileId)).toBe('pilot')
    expect(protectionOf(nextUp.fileId)).toBe('next_up')
    expect(protectionOf(laterPilot.fileId)).toBe('pilot')
  })

  it("counts requests across all of a title's jobs", async () => {
    const movie = await addMovie({ addedAt: ago(60 * DAY_MS) })
    const [job] = await database.db
      .insert(cinemaDownloadJobs)
      .values({
        tmdbMovieId: movie.tmdbMovieId,
        displayTitle: 'Again',
        priority: 'low',
        status: 'cancelled',
      })
      .returning()
    await database.db.insert(cinemaRequests).values({
      userId: viewerId,
      jobId: job!.id,
      priority: 'low',
    })
    const file = (await getEvictionFiles(database.db)).find(
      (f) => f.mediaFileId === movie.fileId,
    )!
    expect(file.requests.count).toBe(1)
    expect(file.downloaded).toBe(true)
    expect(file.hasActiveJob).toBe(false)
  })
})
