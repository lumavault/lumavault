import {
  CHECK_NOW_RECHECK_MS,
  DAY_MS,
} from '#/data/cinema/download-job/constants.js'
import {
  deferDownloadJobRanking,
  pressDownloadJobCheckNow,
  retryDownloadJobRanking,
  setDownloadJobRelease,
} from '#/data/cinema/download-job/update-unranked-download-job.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const MINUTE_MS = 60_000
const pressedAt = new Date('2026-12-30T12:00:00.123Z')

let database: TestDatabase

function after(ms: number): Date {
  return new Date(pressedAt.getTime() + ms)
}

async function insertJob() {
  const [row] = await database.db
    .insert(cinemaDownloadJobs)
    .values({
      tmdbMovieId: 603,
      displayTitle: 'The Matrix',
      priority: 'low',
      mode: 'when_ready',
      rankFailures: 7,
      nextRankAt: after(DAY_MS),
    })
    .returning()
  return row!
}

beforeAll(async () => {
  database = await createTestDatabase()
}, 120_000)

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await database.db.delete(cinemaDownloadJobs)
})

describe('saving a pass that stored nothing', () => {
  it('saves the retry as given when nobody pressed Check now', async () => {
    const job = await insertJob()
    const saved = await deferDownloadJobRanking(database.db, job.id, {
      rankFailures: 8,
      nextRankAt: after(120 * MINUTE_MS),
    })
    expect(saved).toMatchObject({
      rankFailures: 8,
      nextRankAt: after(120 * MINUTE_MS),
    })
  })

  it('caps the next check and keeps the backoff after a press, once', async () => {
    const job = await insertJob()
    await pressDownloadJobCheckNow(database.db, job.id, pressedAt)
    const retry = { rankFailures: 8, nextRankAt: after(120 * MINUTE_MS) }

    const answered = await deferDownloadJobRanking(database.db, job.id, retry)
    expect(answered).toMatchObject({
      rankFailures: 7,
      nextRankAt: after(CHECK_NOW_RECHECK_MS),
    })
    const next = await deferDownloadJobRanking(database.db, job.id, retry)
    expect(next).toMatchObject(retry)
  })

  it('keeps a sooner retry after a press', async () => {
    const job = await insertJob()
    await pressDownloadJobCheckNow(database.db, job.id, pressedAt)
    const read = { ...job, checkNowPressedAt: pressedAt }
    const saved = await retryDownloadJobRanking(database.db, job.id, read, {
      rankFailures: 8,
      nextRankAt: after(10 * MINUTE_MS),
      firstOfferedAt: pressedAt,
    })
    expect(saved).toMatchObject({
      rankFailures: 7,
      nextRankAt: after(10 * MINUTE_MS),
      firstOfferedAt: pressedAt,
    })
  })

  it('still answers a press when the pass moves the release time', async () => {
    const job = await insertJob()
    await pressDownloadJobCheckNow(database.db, job.id, pressedAt)
    await setDownloadJobRelease(database.db, job.id, after(-DAY_MS))
    const saved = await deferDownloadJobRanking(database.db, job.id, {
      rankFailures: 8,
      nextRankAt: after(120 * MINUTE_MS),
    })
    expect(saved).toMatchObject({
      rankFailures: 7,
      nextRankAt: after(CHECK_NOW_RECHECK_MS),
    })
  })

  it('waits for a release time moved past the press', async () => {
    const job = await insertJob()
    await pressDownloadJobCheckNow(database.db, job.id, pressedAt)
    const moved = await setDownloadJobRelease(
      database.db,
      job.id,
      after(DAY_MS),
    )
    expect(moved?.nextRankAt).toEqual(after(DAY_MS))
  })

  it('does not answer an old press again when the job is made due at its release', async () => {
    const job = await insertJob()
    await pressDownloadJobCheckNow(database.db, job.id, pressedAt)
    const retry = { rankFailures: 1, nextRankAt: after(2 * DAY_MS) }
    await deferDownloadJobRanking(database.db, job.id, retry)

    await setDownloadJobRelease(database.db, job.id, after(-DAY_MS))
    const saved = await deferDownloadJobRanking(database.db, job.id, retry)
    expect(saved).toMatchObject(retry)
  })

  it('saves nothing on a job that was cancelled', async () => {
    const job = await insertJob()
    await database.db.update(cinemaDownloadJobs).set({ status: 'cancelled' })
    expect(
      await deferDownloadJobRanking(database.db, job.id, {
        rankFailures: 8,
        nextRankAt: pressedAt,
      }),
    ).toBeNull()
  })
})
