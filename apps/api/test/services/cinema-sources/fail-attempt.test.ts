import { DownloadFailureKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { getDownloadJobEvents } from '#/data/cinema/download-job-event/get-download-job-event.js'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import { cinemaReleaseHistory } from '#/db/schemas/cinema/release-history.js'
import {
  cinemaDownloadJobs,
  type StoredCandidate,
} from '#/db/schemas/cinema/requests.js'
import { LEASE_EXPIRED_ERROR } from '#/routers/cinema-sources/constants.js'
import { failDownloadAttempt } from '#/services/cinema-sources/index.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const MOVIE_TMDB_ID = 603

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
      { kind: 'attempt_failed', details: { candidateIndex: 0 } },
      { kind: 'attempt_started', details: { candidateIndex: 0 } },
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
