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
  evictionHardBlock,
  keepScore,
  rankEvictionCandidates,
} from '#/workers/cinema-sources-eviction/index.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const NOW = new Date('2026-06-01T12:00:00Z')
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

const USAGE_SINCE = ago(90 * DAY_MS)

// What points add to the keep score of a file of this size, which is points per GiB.
function perGib(points: number, bytes: number): number {
  return points / (bytes / 1024 ** 3)
}

let database: TestDatabase
let nextTmdbId = 1
let viewerId: string
let otherViewerId: string

function ago(ms: number): Date {
  return new Date(NOW.getTime() - ms)
}

async function addPlay(
  movie: { movieId: string; fileId: string },
  at: Date,
  userId = viewerId,
) {
  await database.db.insert(cinemaPlaybackEvents).values({
    userId,
    movieId: movie.movieId,
    mediaFileId: movie.fileId,
    kind: 'playback',
    createdAt: at,
  })
}

async function addUnfinishedProgress(movieId: string, at: Date) {
  await database.db.insert(cinemaWatchProgress).values({
    userId: viewerId,
    movieId,
    positionMs: 60_000n,
    durationMs: 600_000n,
    updatedAt: at,
  })
}

async function loadFiles() {
  return getEvictionFiles(database.db, USAGE_SINCE)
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
  otherViewerId = randomUUID()
  await database.db.insert(user).values([
    { id: viewerId, name: 'Viewer', email: `${viewerId}@example.com` },
    { id: otherViewerId, name: 'Other', email: `${otherViewerId}@example.com` },
  ])
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await database.db.delete(cinemaPlaybackEvents)
  await database.db.delete(cinemaWatchProgress)
  await database.db.delete(cinemaRequests)
  await database.db.delete(cinemaDownloadJobs)
  await database.db.delete(cinemaSubtitleTracks)
  await database.db.delete(cinemaMediaFiles)
  await database.db.delete(cinemaEpisodes)
  await database.db.delete(cinemaSeries)
  await database.db.delete(cinemaMovies)
  await database.db.delete(iamObjectClaims)
})

describe('rankEvictionCandidates', () => {
  it('leaves out only a file played in the last 6 hours and one with an active job', async () => {
    const old = { addedAt: ago(60 * DAY_MS) }
    const played = await addMovie(old)
    await addPlay(played, ago(2 * HOUR_MS))
    const busy = await addMovie(old)
    await database.db.insert(cinemaDownloadJobs).values({
      tmdbMovieId: busy.tmdbMovieId,
      displayTitle: 'Busy',
      priority: 'low',
      status: 'downloading',
    })
    // Played 7 hours ago: no longer blocked, only warm.
    const playedEarlier = await addMovie(old)
    await addPlay(playedEarlier, ago(7 * HOUR_MS))
    const handUpload = await addMovie({ ...old, downloaded: false })

    const files = await loadFiles()
    const blockOf = (fileId: string) =>
      evictionHardBlock(
        files.find((f) => f.mediaFileId === fileId)!,
        NOW,
      )
    expect(blockOf(played.fileId)).toBe('recently_played')
    expect(blockOf(busy.fileId)).toBe('active_job')
    expect(blockOf(playedEarlier.fileId)).toBeNull()
    expect(blockOf(handUpload.fileId)).toBeNull()

    const ranked = rankEvictionCandidates(files, NOW)
    expect(ranked.map((c) => c.file.mediaFileId).sort()).toEqual(
      [playedEarlier.fileId, handUpload.fileId].sort(),
    )
  })

  it('ranks a pilot, a hand upload, and a partly watched file after colder files', async () => {
    const old = { addedAt: ago(60 * DAY_MS) }
    const series = await addSeries()
    const pilot = await addEpisode(series, 1, 1, old)
    const coldEpisode = await addEpisode(series, 1, 5, old)
    const handUpload = await addMovie({ ...old, downloaded: false })
    const partlyWatched = await addMovie(old)
    await addUnfinishedProgress(partlyWatched.movieId, ago(3 * DAY_MS))
    const cold = await addMovie(old)
    const colder = await addMovie({ addedAt: ago(120 * DAY_MS) })

    // A series with specials and no season 1: season 2 holds the pilot, specials never do.
    const laterSeries = await addSeries()
    const special = await addEpisode(laterSeries, 0, 1, old)
    const laterPilot = await addEpisode(laterSeries, 2, 1, old)

    const ranked = rankEvictionCandidates(await loadFiles(), NOW)
    const order = ranked.map((c) => c.file.mediaFileId)
    expect(order.slice(0, 4)).toEqual([
      colder.fileId,
      // Equally cold and equally sized, so in ID order.
      ...[cold.fileId, coldEpisode.fileId, special.fileId].sort(),
    ])
    expect(order.slice(4, 6).sort()).toEqual(
      [pilot.fileId, laterPilot.fileId].sort(),
    )
    expect(order.slice(6)).toEqual([partlyWatched.fileId, handUpload.fileId])

    const kindsOf = (fileId: string) =>
      ranked
        .find((c) => c.file.mediaFileId === fileId)!
        .keep.factors.map((f) => f.kind)
    expect(kindsOf(pilot.fileId)).toEqual(['pilot'])
    expect(kindsOf(laterPilot.fileId)).toEqual(['pilot'])
    expect(kindsOf(special.fileId)).toEqual([])
    expect(kindsOf(handUpload.fileId)).toEqual(['hand_upload'])
    expect(kindsOf(partlyWatched.fileId)).toEqual(['partly_watched'])
  })

  it('fades the next up, partly watched, and recently added bonuses over 14 days', async () => {
    const series = await addSeries()
    const watched = await addEpisode(series, 1, 2, {
      addedAt: ago(60 * DAY_MS),
    })
    await database.db.insert(cinemaWatchProgress).values({
      userId: viewerId,
      episodeId: watched.episodeId,
      positionMs: 600_000n,
      durationMs: 600_000n,
      finished: true,
      updatedAt: ago(7 * DAY_MS),
    })
    const nextUp = await addEpisode(series, 1, 3, { addedAt: ago(60 * DAY_MS) })
    const added = await addMovie({ addedAt: ago(7 * DAY_MS) })
    const stale = await addMovie({ addedAt: ago(60 * DAY_MS) })
    await addUnfinishedProgress(stale.movieId, ago(15 * DAY_MS))

    const files = await loadFiles()
    const factorsOf = (fileId: string) =>
      keepScore(
        files.find((f) => f.mediaFileId === fileId)!,
        NOW,
      ).factors
    // A week into the window, each bonus is worth half its points.
    expect(factorsOf(nextUp.fileId)).toEqual([
      { kind: 'next_up', value: perGib(10, 1000) },
    ])
    expect(factorsOf(added.fileId)).toEqual([
      { kind: 'recently_added', value: perGib(5, 1000) },
    ])
    expect(factorsOf(stale.fileId)).toEqual([])
  })

  it('divides the score by size, so a big file goes before a warmer small one', async () => {
    const big = await addMovie({ addedAt: ago(10 * DAY_MS), bytes: 40_000n })
    const small = await addMovie({ addedAt: ago(60 * DAY_MS), bytes: 1000n })
    const ranked = rankEvictionCandidates(await loadFiles(), NOW)
    expect(ranked.map((c) => c.file.mediaFileId)).toEqual([
      big.fileId,
      small.fileId,
    ])
  })

  it('scores plays, distinct viewers, and requests from the last 90 days', async () => {
    const movie = await addMovie({ addedAt: ago(200 * DAY_MS) })
    await addPlay(movie, ago(10 * DAY_MS))
    await addPlay(movie, ago(20 * DAY_MS))
    await addPlay(movie, ago(30 * DAY_MS), otherViewerId)
    await addPlay(movie, ago(100 * DAY_MS), otherViewerId)
    const subtitleObject = await claim(100n)
    await database.db.insert(cinemaSubtitleTracks).values({
      mediaFileId: movie.fileId,
      objectId: subtitleObject,
    })
    // Requests on every job for the title count, history included, but only recent ones.
    const [cancelled] = await database.db
      .insert(cinemaDownloadJobs)
      .values({
        tmdbMovieId: movie.tmdbMovieId,
        displayTitle: 'Again',
        priority: 'low',
        status: 'cancelled',
      })
      .returning()
    await database.db.insert(cinemaRequests).values([
      { userId: viewerId, jobId: cancelled!.id, priority: 'low' },
      {
        userId: otherViewerId,
        jobId: cancelled!.id,
        priority: 'low',
        createdAt: ago(120 * DAY_MS),
      },
    ])

    const file = (await loadFiles()).find(
      (f) => f.mediaFileId === movie.fileId,
    )!
    expect(file.sizeBytes).toBe(1100n)
    expect(file.playback).toEqual({
      lastAt: ago(10 * DAY_MS),
      plays: 3,
      viewers: 2,
    })
    expect(file.requests).toBe(1)
    expect(file.downloaded).toBe(true)
    expect(file.hasActiveJob).toBe(false)

    const keep = keepScore(file, NOW)
    expect(keep.factors).toEqual([
      { kind: 'plays', value: perGib(3, 1100) },
      { kind: 'distinct_viewers', value: perGib(10, 1100) },
      { kind: 'requests', value: perGib(3, 1100) },
    ])
    // The last activity base, played 10 days ago with a 30 day half-life, adds the rest.
    expect(keep.score / perGib(1, 1100)).toBeCloseTo(
      16 + 10 * 0.5 ** (1 / 3),
      6,
    )
  })
})
