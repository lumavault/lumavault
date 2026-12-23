import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import {
  getDownloadJobCancellerNames,
  getFinishedMediaFileId,
} from '#/data/cinema/download-job-event/get-download-job-event.js'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import { user } from '#/db/schemas/auth.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let database: TestDatabase
let nextMovieId = 1

async function queueJob(): Promise<string> {
  const row = await createDownloadJobIfNoneActive(database.db, {
    target: { kind: 'movie', tmdbMovieId: nextMovieId++ },
    displayTitle: 'Movie',
    priority: 'high',
    mode: 'when_ready',
  })
  return row!.id
}

beforeAll(async () => {
  database = await createTestDatabase()
})

afterAll(async () => {
  await database?.drop()
})

describe('getFinishedMediaFileId', () => {
  it('reads the media file from the latest finished event', async () => {
    const jobId = await queueJob()
    await createDownloadJobEvents(database.db, [
      { jobId, kind: 'claimed', details: {} },
      {
        jobId,
        kind: 'finished',
        details: { candidateIndex: 0, mediaFileId: 'file-old' },
      },
    ])
    await createDownloadJobEvents(database.db, [
      {
        jobId,
        kind: 'finished',
        details: { candidateIndex: 1, mediaFileId: 'file-new' },
      },
    ])

    expect(await getFinishedMediaFileId(database.db, jobId)).toBe('file-new')
  })

  it('returns null for a job that never finished', async () => {
    const jobId = await queueJob()
    await createDownloadJobEvents(database.db, [
      { jobId, kind: 'claimed', details: {} },
    ])

    expect(await getFinishedMediaFileId(database.db, jobId)).toBeNull()
  })
})

describe('getDownloadJobCancellerNames', () => {
  it('names who cancelled each job, leaving out jobs nobody is named for', async () => {
    await database.db.insert(user).values({
      id: 'canceller',
      name: 'Sam Admin',
      email: 'sam@example.com',
    })
    const cancelled = await queueJob()
    const unnamed = await queueJob()
    const running = await queueJob()
    await createDownloadJobEvents(database.db, [
      {
        jobId: cancelled,
        kind: 'cancelled',
        details: { bySuperAdmin: true },
        userId: 'canceller',
      },
      // A cancel with no account on record.
      { jobId: unnamed, kind: 'cancelled', details: { bySuperAdmin: true } },
      { jobId: running, kind: 'claimed', details: {}, userId: 'canceller' },
    ])

    expect(
      await getDownloadJobCancellerNames(database.db, [
        cancelled,
        unnamed,
        running,
      ]),
    ).toEqual(new Map([[cancelled, 'Sam Admin']]))
    expect(await getDownloadJobCancellerNames(database.db, [])).toEqual(
      new Map(),
    )
  })
})
