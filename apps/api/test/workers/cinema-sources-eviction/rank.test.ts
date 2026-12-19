import { randomUUID } from 'node:crypto'
import { HOUSEHOLD_MEMBER_ROLE, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import { getEvictionFiles } from '#/data/cinema/eviction/get-eviction-files.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaSubtitleTracks,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { cinemaMyList } from '#/db/schemas/cinema/discovery.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import { cinemaPlaybackEvents } from '#/db/schemas/cinema/storage.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import type { IamApp } from '#/iam/constants.js'
import {
  evictionHardBlock,
  fairShareOverages,
  keepScore,
  rankEvictionCandidates,
} from '#/workers/cinema-sources-eviction/index.js'
import { myListTitleOf } from '#test/support/cinema.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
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
let adminId: string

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

// Older than the usage window, so it charges the requester without adding a request bonus.
async function addRequest(fileId: string, userId: string) {
  const [job] = await database.db
    .select({ id: cinemaDownloadJobs.id })
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.mediaFileId, fileId))
  await database.db.insert(cinemaRequests).values({
    userId,
    jobId: job!.id,
    priority: 'low',
    createdAt: ago(120 * DAY_MS),
  })
}

// A new user in a new household with these apps on, or in no household when apps is null.
async function addUser(
  apps: IamApp[] | null,
  role: string | null = null,
): Promise<string> {
  const id = randomUUID()
  await database.db
    .insert(user)
    .values({ id, name: 'Saver', email: `${id}@example.com`, role })
  if (apps) {
    const org = await createOrganization(database.db, {
      name: `Household ${id}`,
      createdAt: NOW,
    })
    await createMember(database.db, {
      organizationId: org.id,
      userId: id,
      role: HOUSEHOLD_MEMBER_ROLE,
      createdAt: NOW,
    })
    await createHousehold(database.db, {
      householdId: org.id,
      storageCapBytes: 10n * 2n ** 30n,
      enabledApps: apps,
      memberLimit: 5,
    })
  }
  return id
}

async function save(
  userId: string,
  title: { movieId: string } | { seriesId: string },
  at: Date,
) {
  await database.db.insert(cinemaMyList).values({
    userId,
    ...(await myListTitleOf(database.db, title)),
    addedAt: at,
  })
}

async function saveOutside(
  userId: string,
  kind: 'movie' | 'series',
  tmdbId: number,
  at: Date,
) {
  await database.db
    .insert(cinemaMyList)
    .values({ userId, kind, tmdbId, addedAt: at })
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
  adminId = randomUUID()
  await database.db.insert(user).values([
    { id: viewerId, name: 'Viewer', email: `${viewerId}@example.com` },
    { id: otherViewerId, name: 'Other', email: `${otherViewerId}@example.com` },
    { id: adminId, name: 'Admin', email: `${adminId}@example.com` },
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

  it("ranks the files of a viewer over their fair share before the other viewer's equally cold ones", async () => {
    const old = { addedAt: ago(60 * DAY_MS) }
    const mine = [await addMovie(old), await addMovie(old), await addMovie(old)]
    for (const movie of mine) await addRequest(movie.fileId, viewerId)
    const theirs = await addMovie(old)
    await addRequest(theirs.fileId, otherViewerId)
    // Downloaded, but its requesters are gone: charged to no one and neutral.
    const orphan = await addMovie(old)

    // Five equal files and two people charged: a share is 2.5 files, the viewer is charged 3.
    const files = await loadFiles()
    expect(fairShareOverages(files)).toEqual(new Map([[viewerId, 1.2]]))

    const ranked = rankEvictionCandidates(files, NOW)
    const order = ranked.map((c) => c.file.mediaFileId)
    expect(order.slice(0, 3).sort()).toEqual(mine.map((m) => m.fileId).sort())
    expect(order.slice(3).sort()).toEqual([theirs.fileId, orphan.fileId].sort())

    const keepOf = (fileId: string) =>
      ranked.find((c) => c.file.mediaFileId === fileId)!.keep
    const neutral = keepOf(theirs.fileId)
    expect(neutral.factors).toEqual([])
    expect(keepOf(orphan.fileId)).toEqual(neutral)
    // Charged 1.2 times the share, so the score is divided by 1.2.
    const penalized = keepOf(mine[0]!.fileId)
    expect(penalized.score).toBeCloseTo(neutral.score / 1.2, 9)
    expect(penalized.factors.map((f) => f.kind)).toEqual(['fair_share'])
    expect(penalized.factors[0]!.value).toBeCloseTo(
      penalized.score - neutral.score,
      9,
    )
  })

  it('averages the fair share effect of everyone a shared file is charged to', async () => {
    const old = { addedAt: ago(60 * DAY_MS) }
    const shared = await addMovie(old)
    await addRequest(shared.fileId, viewerId)
    await addRequest(shared.fileId, otherViewerId)
    const mine = await addMovie(old)
    await addRequest(mine.fileId, viewerId)
    const alsoMine = await addMovie(old)
    await addRequest(alsoMine.fileId, viewerId)

    // A share is 1.5 files; the viewer is charged 2.5 and the other viewer 0.5.
    const files = await loadFiles()
    expect(fairShareOverages(files)).toEqual(new Map([[viewerId, 2.5 / 1.5]]))

    const ranked = rankEvictionCandidates(files, NOW)
    const keepOf = (fileId: string) =>
      ranked.find((c) => c.file.mediaFileId === fileId)!.keep
    const unscaled = keepScore(
      files.find((f) => f.mediaFileId === shared.fileId)!,
      NOW,
    ).score
    // The viewer's half keeps 0.6 of the score and the other viewer's half all of it.
    expect(keepOf(mine.fileId).score).toBeCloseTo(unscaled * 0.6, 9)
    expect(keepOf(shared.fileId).score).toBeCloseTo(unscaled * 0.8, 9)
    expect(ranked.at(-1)!.file.mediaFileId).toBe(shared.fileId)
  })

  it('charges a Super-Admin nothing for hand uploads, even on titles they requested', async () => {
    const old = { addedAt: ago(60 * DAY_MS) }
    const uploads = [
      await addMovie({ ...old, downloaded: false }),
      await addMovie({ ...old, downloaded: false }),
      await addMovie({ ...old, downloaded: false }),
    ]
    for (const upload of uploads) {
      const [job] = await database.db
        .insert(cinemaDownloadJobs)
        .values({
          tmdbMovieId: upload.tmdbMovieId,
          displayTitle: 'Requested before the upload',
          priority: 'low',
          status: 'cancelled',
        })
        .returning()
      await database.db
        .insert(cinemaRequests)
        .values({ userId: adminId, jobId: job!.id, priority: 'low' })
    }
    const mine = await addMovie(old)
    await addRequest(mine.fileId, viewerId)
    const theirs = await addMovie(old)
    await addRequest(theirs.fileId, otherViewerId)

    const files = await loadFiles()
    expect(
      files.find((f) => f.mediaFileId === uploads[0]!.fileId)!.requesterIds,
    ).toEqual([adminId])
    // Only the two viewers are charged, one file each, so no one is over.
    expect(fairShareOverages(files)).toEqual(new Map())
    for (const candidate of rankEvictionCandidates(files, NOW)) {
      expect(candidate.keep.factors.map((f) => f.kind)).not.toContain(
        'fair_share',
      )
    }
  })

  it('splits 5 My List points per saver across a title, so a movie and a series gain the same', async () => {
    const old = { addedAt: ago(60 * DAY_MS) }
    const saver = await addUser(['cinema'])
    // A Super-Admin with no household passes the Cinema access check too.
    const superAdmin = await addUser(null, SUPER_ADMIN_ROLE)
    const movie = await addMovie(old)
    const series = await addSeries()
    const short = await addEpisode(series, 1, 1, { ...old, bytes: 1000n })
    const long = await addEpisode(series, 1, 2, { ...old, bytes: 3000n })
    await save(saver, { movieId: movie.movieId }, ago(DAY_MS))
    await save(superAdmin, { movieId: movie.movieId }, ago(DAY_MS))
    await save(saver, { seriesId: series.id }, ago(DAY_MS))

    const files = await loadFiles()
    const myListOf = (fileId: string) =>
      keepScore(
        files.find((f) => f.mediaFileId === fileId)!,
        NOW,
      ).factors.find((f) => f.kind === 'my_list')?.value
    expect(myListOf(movie.fileId)).toBeCloseTo(perGib(10, 1000), 6)
    // 1.25 points on the 1000-byte episode and 3.75 on the 3000-byte one: 5 for the series.
    expect(myListOf(short.fileId)).toBeCloseTo(perGib(1.25, 1000), 6)
    expect(myListOf(long.fileId)).toBeCloseTo(perGib(3.75, 3000), 6)
  })

  it("ignores a viewer's 51st-newest save, a save over 90 days old, and savers without Cinema access", async () => {
    const old = { addedAt: ago(60 * DAY_MS) }
    const saver = await addUser(['cinema'])
    const noCinema = await addUser(['photos'])
    const noHousehold = await addUser(null)
    const fiftyFirst = await addMovie(old)
    const stale = await addMovie(old)
    const counted = await addMovie(old)
    await save(saver, { movieId: fiftyFirst.movieId }, ago(10 * DAY_MS))
    // Fifty newer saves of catalog titles with no file push the save above out.
    for (let i = 0; i < 50; i++) {
      const [movie] = await database.db
        .insert(cinemaMovies)
        .values({ tmdbId: nextTmdbId++, title: 'Saved' })
        .returning()
      await save(saver, { movieId: movie!.id }, ago(DAY_MS))
    }
    const other = await addUser(['cinema'])
    await save(other, { movieId: stale.movieId }, ago(91 * DAY_MS))
    await save(other, { movieId: counted.movieId }, ago(89 * DAY_MS))
    await save(noCinema, { movieId: stale.movieId }, ago(DAY_MS))
    await save(noHousehold, { movieId: stale.movieId }, ago(DAY_MS))

    const files = await loadFiles()
    const saversOf = (fileId: string) =>
      files.find((f) => f.mediaFileId === fileId)!.myList.savers
    expect(saversOf(fiftyFirst.fileId)).toBe(0)
    expect(saversOf(stale.fileId)).toBe(0)
    expect(saversOf(counted.fileId)).toBe(1)
    const factorKinds = (fileId: string) =>
      keepScore(
        files.find((f) => f.mediaFileId === fileId)!,
        NOW,
      ).factors.map((f) => f.kind)
    expect(factorKinds(fiftyFirst.fileId)).not.toContain('my_list')
    expect(factorKinds(stale.fileId)).not.toContain('my_list')
  })

  it('caps over library saves only and keeps movies and series with one TMDB number apart', async () => {
    const old = { addedAt: ago(60 * DAY_MS) }
    const saver = await addUser(['cinema'])
    const movie = await addMovie(old)
    await save(saver, { movieId: movie.movieId }, ago(10 * DAY_MS))
    // Fifty newer saves of titles outside the library do not push the save above out.
    for (let i = 0; i < 50; i++) {
      await saveOutside(saver, 'movie', 900_000 + i, ago(DAY_MS))
    }
    // A series save with the movie's TMDB number is a different title.
    const { tmdbId } = await myListTitleOf(database.db, {
      movieId: movie.movieId,
    })
    const other = await addUser(['cinema'])
    await saveOutside(other, 'series', tmdbId, ago(DAY_MS))

    const files = await loadFiles()
    expect(
      files.find((f) => f.mediaFileId === movie.fileId)!.myList.savers,
    ).toBe(1)
  })
})
