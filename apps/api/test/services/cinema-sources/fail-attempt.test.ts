import { DownloadFailureKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { getDownloadJobEvents } from '#/data/cinema/download-job-event/get-download-job-event.js'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import type {
  DownloadJobRow,
  MissingAudioValue,
} from '#/data/cinema/download-job/types.js'
import { cinemaReleaseHistory } from '#/db/schemas/cinema/release-history.js'
import {
  cinemaDownloadJobs,
  type StoredCandidate,
} from '#/db/schemas/cinema/requests.js'
import type { TmdbClient } from '#/lib/tmdb/index.js'
import { LEASE_EXPIRED_ERROR } from '#/routers/cinema-sources/constants.js'
import {
  candidateContextFor,
  failDownloadAttempt,
} from '#/services/cinema-sources/index.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const MOVIE_TMDB_ID = 603
const ATTACK_ON_TITAN_TMDB_ID = 1429

let database: TestDatabase

function torrent(digit: string): StoredCandidate {
  return {
    sourceId: '00000000-0000-4000-8000-0000000000aa',
    sourceName: 'Alpha',
    streamTitle: digit,
    transport: 'bittorrent',
    infoHash: digit.repeat(40),
    fileIndex: 0,
  }
}

// A Play now job still racing its first three candidates.
async function racingJob(
  candidates: StoredCandidate[],
): Promise<DownloadJobRow> {
  const job = await createDownloadJobIfNoneActive(database.db, {
    target: { kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID },
    displayTitle: 'Title',
    priority: 'high',
    mode: 'asap',
  })
  const [row] = await database.db
    .update(cinemaDownloadJobs)
    .set({ status: 'queued', candidates, leaseExpirations: 3 })
    .where(eq(cinemaDownloadJobs.id, job!.id))
    .returning()
  return row!
}

// Fails the job the way the lease sweep does after too many expiries.
function failFromSweep(job: DownloadJobRow) {
  return database.db.transaction((tx) =>
    failDownloadAttempt(tx, job, {
      details: {
        error: LEASE_EXPIRED_ERROR,
        kind: DownloadFailureKind.RELEASE,
      },
      recordRelease: true,
    }),
  )
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await database.db.delete(cinemaDownloadJobs)
  await database.db.delete(cinemaReleaseHistory)
})

describe('failDownloadAttempt on a race with no winner', () => {
  it('falls back to the top candidate alone and blames no raced release', async () => {
    const job = await racingJob([torrent('1'), torrent('2'), torrent('3')])

    const outcome = await failFromSweep(job)

    expect(outcome).toMatchObject({
      kind: 'next',
      candidate: { infoHash: '1'.repeat(40) },
      row: { attempts: 0, raceWinner: 0, leaseExpirations: 0 },
    })
    expect(await database.db.select().from(cinemaReleaseHistory)).toEqual([])
    const events = await getDownloadJobEvents(database.db, job.id)
    expect(events.map((e) => e.event)).toMatchObject([
      { kind: 'attempt_failed', details: { error: LEASE_EXPIRED_ERROR } },
      { kind: 'attempt_started' },
    ])
  })

  it('blames the release once the race is over', async () => {
    const job = await racingJob([torrent('1'), torrent('2')])
    const fallenBack = await failFromSweep(job)
    if (fallenBack.kind !== 'next') {
      throw new Error('expected the job to fall back')
    }

    const outcome = await failFromSweep(fallenBack.row)

    expect(outcome).toMatchObject({
      kind: 'next',
      candidate: { infoHash: '2'.repeat(40) },
      row: { attempts: 1 },
    })
    const history = await database.db.select().from(cinemaReleaseHistory)
    expect(history.map((r) => r.infoHash)).toEqual(['1'.repeat(40)])
  })
})

// A When ready Attack on Titan episode job downloading its first candidate.
async function episodeJob(
  episodeNumber: number,
  candidates: StoredCandidate[],
  audio: { audioLanguage?: string; whenAudioMissing?: MissingAudioValue } = {},
): Promise<DownloadJobRow> {
  const job = await createDownloadJobIfNoneActive(database.db, {
    target: {
      kind: 'episode',
      tmdbSeriesId: ATTACK_ON_TITAN_TMDB_ID,
      seasonNumber: 1,
      episodeNumber,
    },
    displayTitle: `Attack on Titan S01E0${episodeNumber}`,
    priority: 'high',
    mode: 'when_ready',
    ...audio,
  })
  const [row] = await database.db
    .update(cinemaDownloadJobs)
    .set({ status: 'downloading', candidates, originalLanguage: 'ja' })
    .where(eq(cinemaDownloadJobs.id, job!.id))
    .returning()
  return row!
}

// Fails the current candidate the way FailDownloadJob does for the given kind.
function failAs(job: DownloadJobRow, kind: DownloadFailureKind) {
  return database.db.transaction((tx) =>
    failDownloadAttempt(tx, job, {
      details: { error: `failed as ${kind}`, kind },
      recordRelease:
        kind !== DownloadFailureKind.SKIPPED &&
        kind !== DownloadFailureKind.WRONG_AUDIO,
    }),
  )
}

// Fails one candidate after another with the given kinds and returns the last outcome.
async function failInTurn(job: DownloadJobRow, kinds: DownloadFailureKind[]) {
  let current = job
  let outcome = await failAs(current, kinds[0]!)
  for (const kind of kinds.slice(1)) {
    if (outcome.kind !== 'next') {
      throw new Error('expected the job to move on')
    }
    current = outcome.row
    outcome = await failAs(current, kind)
  }
  return outcome
}

async function jobRow(jobId: string): Promise<DownloadJobRow> {
  const [row] = await database.db
    .select()
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.id, jobId))
  return row!
}

const englishPacks = [torrent('1'), torrent('2'), torrent('3')]
const WRONG_AUDIO = DownloadFailureKind.WRONG_AUDIO
const RELEASE = DownloadFailureKind.RELEASE

describe('failDownloadAttempt when no release has the chosen audio', () => {
  it('falls back to the best English pack with the audio check off', async () => {
    const job = await episodeJob(1, englishPacks)

    const outcome = await failInTurn(job, [
      WRONG_AUDIO,
      WRONG_AUDIO,
      WRONG_AUDIO,
    ])

    expect(outcome).toMatchObject({
      kind: 'next',
      candidate: { infoHash: '1'.repeat(40) },
      row: {
        status: 'downloading',
        attempts: 0,
        candidates: englishPacks,
        audioLanguage: 'en',
        audioCheck: false,
        raceWinner: null,
      },
    })
    const events = await getDownloadJobEvents(database.db, job.id)
    expect(events.map((e) => e.event.kind).slice(-2)).toEqual([
      'attempt_failed',
      'attempt_started',
    ])
    expect(await database.db.select().from(cinemaReleaseHistory)).toEqual([])
  })

  it('ends with the downloader error when the English round fails too', async () => {
    const job = await episodeJob(1, englishPacks)

    const outcome = await failInTurn(job, [
      WRONG_AUDIO,
      WRONG_AUDIO,
      WRONG_AUDIO,
      RELEASE,
      RELEASE,
      RELEASE,
    ])

    expect(outcome).toEqual({ kind: 'unavailable' })
    expect(await jobRow(job.id)).toMatchObject({
      status: 'unavailable',
      error: `failed as ${RELEASE}`,
    })
  })

  it('falls back one candidate at a time in a relay mode', async () => {
    const job = await episodeJob(1, englishPacks)
    // A Play now job whose race the third candidate won, now moved to the front.
    const [raced] = await database.db
      .update(cinemaDownloadJobs)
      .set({ mode: 'asap', raceWinner: 2 })
      .where(eq(cinemaDownloadJobs.id, job.id))
      .returning()

    const outcome = await failInTurn(raced!, [
      WRONG_AUDIO,
      WRONG_AUDIO,
      WRONG_AUDIO,
    ])

    expect(outcome).toMatchObject({
      kind: 'next',
      candidate: { infoHash: '1'.repeat(40) },
      row: { attempts: 0, raceWinner: 0, audioCheck: false },
    })
  })

  it('retries only the candidates dropped for missing audio', async () => {
    const job = await episodeJob(1, englishPacks)

    const outcome = await failInTurn(job, [RELEASE, WRONG_AUDIO, WRONG_AUDIO])

    expect(outcome).toMatchObject({
      kind: 'next',
      candidate: { infoHash: '2'.repeat(40) },
      row: { attempts: 0, candidates: [torrent('2'), torrent('3')] },
    })
  })

  it('ends unavailable naming the language under stop', async () => {
    const job = await episodeJob(1, englishPacks, { whenAudioMissing: 'stop' })

    const outcome = await failInTurn(job, [
      WRONG_AUDIO,
      WRONG_AUDIO,
      WRONG_AUDIO,
    ])

    expect(outcome).toEqual({ kind: 'unavailable' })
    expect(await jobRow(job.id)).toMatchObject({
      status: 'unavailable',
      error: 'No release has Japanese audio',
      audioCheck: true,
    })
    const events = await getDownloadJobEvents(database.db, job.id)
    expect(events.at(-1)!.event).toMatchObject({
      kind: 'unavailable',
      details: { error: 'No release has Japanese audio' },
    })
  })

  it('ends unavailable when English itself is missing', async () => {
    const job = await episodeJob(1, englishPacks, { audioLanguage: 'en' })

    const outcome = await failInTurn(job, [
      WRONG_AUDIO,
      WRONG_AUDIO,
      WRONG_AUDIO,
    ])

    expect(outcome).toEqual({ kind: 'unavailable' })
    expect((await jobRow(job.id)).error).toBe('No release has English audio')
  })

  it('lets an English request use a pack a Japanese request dropped', async () => {
    const pack = torrent('1')
    const japanese = await episodeJob(1, [pack, torrent('2')])
    const english = await episodeJob(2, [pack], { audioLanguage: 'en' })
    await database.db
      .update(cinemaDownloadJobs)
      .set({ status: 'queued' })
      .where(eq(cinemaDownloadJobs.id, english.id))

    await failAs(japanese, WRONG_AUDIO)

    expect((await jobRow(english.id)).candidates).toEqual([pack])
    const tmdb = {
      getSeriesOriginalLanguage: async () => 'ja',
    } as unknown as TmdbClient
    const context = await candidateContextFor(
      database.db,
      tmdb,
      {
        kind: 'episode',
        tmdbSeriesId: ATTACK_ON_TITAN_TMDB_ID,
        seasonNumber: 1,
        episodeNumber: 2,
      },
      { preset: '1080p', relayFirst: false },
      { audioLanguage: 'en', whenAudioMissing: 'fall_back_to_english' },
    )
    expect([...(context.badInfoHashes ?? [])]).not.toContain(pack.infoHash)
  })
})
