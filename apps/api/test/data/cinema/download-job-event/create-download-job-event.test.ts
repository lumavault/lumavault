import {
  CandidateOutcome,
  RequestMode,
  RequestPriority,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import { getDownloadJobEvents } from '#/data/cinema/download-job-event/get-download-job-event.js'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import { user } from '#/db/schemas/auth.js'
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
  await database.db.insert(user).values({
    id: 'viewer-1',
    name: 'Viewer',
    email: 'viewer-1@example.com',
    emailVerified: true,
  })
})

afterAll(async () => {
  await database?.drop()
})

describe('download job events', () => {
  it('stores details as proto JSON and lists one job oldest first', async () => {
    const jobId = await queueJob()
    const otherJobId = await queueJob()

    await database.db.transaction(async (tx) => {
      await createDownloadJobEvents(tx, [
        {
          jobId,
          kind: 'requested',
          details: {
            mode: RequestMode.ASAP,
            priority: RequestPriority.HIGH,
          },
          userId: 'viewer-1',
        },
        {
          jobId,
          kind: 'ranked',
          details: {
            mode: RequestMode.ASAP,
            candidates: [
              {
                candidate: { sourceName: 'Alpha', sizeBytes: 5n },
                verdict: { outcome: CandidateOutcome.KEPT, rank: 0 },
              },
            ],
          },
        },
      ])
    })
    await createDownloadJobEvents(database.db, [
      { jobId: otherJobId, kind: 'requeued', details: {} },
    ])
    await createDownloadJobEvents(database.db, [])

    const events = await getDownloadJobEvents(database.db, jobId)

    expect(events.map((e) => e.event.kind)).toEqual(['requested', 'ranked'])
    expect(events[0]!.user).toEqual({ name: 'Viewer' })
    expect(events[0]!.event.details).toEqual({
      mode: 'REQUEST_MODE_ASAP',
      priority: 'REQUEST_PRIORITY_HIGH',
    })
    expect(events[1]!.user).toBeNull()
    expect(events[1]!.event.details).toEqual({
      mode: 'REQUEST_MODE_ASAP',
      candidates: [
        {
          candidate: { sourceName: 'Alpha', sizeBytes: '5' },
          verdict: { outcome: 'CANDIDATE_OUTCOME_KEPT', rank: 0 },
        },
      ],
    })
    expect(
      (await getDownloadJobEvents(database.db, otherJobId)).map(
        (e) => e.event.kind,
      ),
    ).toEqual(['requeued'])
  })

  it('writes nothing when the surrounding transaction rolls back', async () => {
    const jobId = await queueJob()

    await expect(
      database.db.transaction(async (tx) => {
        await createDownloadJobEvents(tx, [
          { jobId, kind: 'claimed', details: {} },
        ])
        throw new Error('rolled back')
      }),
    ).rejects.toThrow('rolled back')

    expect(await getDownloadJobEvents(database.db, jobId)).toEqual([])
  })
})
