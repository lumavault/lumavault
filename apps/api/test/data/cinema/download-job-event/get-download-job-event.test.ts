import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import { getFinishedMediaFileId } from '#/data/cinema/download-job-event/get-download-job-event.js'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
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
  await pushAllSchemas(database)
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
