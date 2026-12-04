import { randomUUID } from 'node:crypto'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import type {
  DownloadJobRow,
  NewDownloadJob,
} from '#/data/cinema/download-job/types.js'
import {
  claimNextDownloadJob,
  raiseDownloadJobMode,
  raiseDownloadJobPriority,
  releaseLeasedDownloadJob,
  updateLeasedDownloadJob,
} from '#/data/cinema/download-job/update-download-job.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
  type StoredCandidate,
} from '#/db/schemas/cinema/requests.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const CANDIDATES: StoredCandidate[] = [
  {
    sourceId: randomUUID(),
    sourceName: 'Good',
    streamTitle: 'Movie 1080p',
    transport: 'https',
    httpsUrl: 'https://cdn.example/movie.mp4',
  },
]
const LEASE_EXPIRES_AT = new Date('2030-01-01T00:00:00Z')

let database: TestDatabase
let nextMovieId = 1

async function queue(
  priority: NewDownloadJob['priority'],
  options: { withCandidates?: boolean; mode?: NewDownloadJob['mode'] } = {},
): Promise<DownloadJobRow> {
  const row = await createDownloadJobIfNoneActive(database.db, {
    target: { kind: 'movie', tmdbMovieId: nextMovieId++ },
    displayTitle: 'Movie',
    priority,
    mode: options.mode ?? 'when_ready',
  })
  if (options.withCandidates === false) {
    return row!
  }
  const [updated] = await database.db
    .update(cinemaDownloadJobs)
    .set({ candidates: CANDIDATES })
    .where(eq(cinemaDownloadJobs.id, row!.id))
    .returning()
  return updated!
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
})

describe('createDownloadJobIfNoneActive', () => {
  it('returns null while the title has an active job', async () => {
    const target = { kind: 'movie' as const, tmdbMovieId: 77 }
    const input = {
      target,
      displayTitle: 'Movie',
      priority: 'low' as const,
      mode: 'when_ready' as const,
    }
    expect(
      await createDownloadJobIfNoneActive(database.db, input),
    ).not.toBeNull()
    expect(await createDownloadJobIfNoneActive(database.db, input)).toBeNull()
  })
})

describe('raiseDownloadJobPriority', () => {
  it('raises but never lowers', async () => {
    const job = await queue('low')
    await raiseDownloadJobPriority(database.db, job.id, 'medium')
    await raiseDownloadJobPriority(database.db, job.id, 'low')
    const [row] = await database.db.select().from(cinemaDownloadJobs)
    expect(row!.priority).toBe('medium')
  })
})

describe('raiseDownloadJobMode', () => {
  it('clears a queued job so its candidates are chosen again for Play now', async () => {
    const job = await queue('low')
    const raised = await raiseDownloadJobMode(database.db, job.id, 'asap')
    expect(raised).toMatchObject({
      mode: 'asap',
      candidates: null,
      attempts: 0,
      raceWinner: null,
    })
    expect(await raiseDownloadJobMode(database.db, job.id, 'asap')).toBeNull()
  })

  it('raises When ready to Wait for quality and Wait for quality to Play now, never back', async () => {
    const job = await queue('low')
    expect(
      await raiseDownloadJobMode(database.db, job.id, 'wait_for_quality'),
    ).toMatchObject({ mode: 'wait_for_quality', candidates: null })
    expect(
      await raiseDownloadJobMode(database.db, job.id, 'when_ready'),
    ).toBeNull()
    expect(
      await raiseDownloadJobMode(database.db, job.id, 'asap'),
    ).toMatchObject({ mode: 'asap' })
    expect(
      await raiseDownloadJobMode(database.db, job.id, 'wait_for_quality'),
    ).toBeNull()
  })

  it('keeps a downloading Wait for quality job racing when Play now joins', async () => {
    await queue('high', { mode: 'wait_for_quality' })
    const claimed = (await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT))!
    const raised = await raiseDownloadJobMode(database.db, claimed.id, 'asap')
    expect(raised).toMatchObject({
      mode: 'asap',
      status: 'downloading',
      candidates: CANDIDATES,
      raceWinner: null,
    })
  })

  it('keeps a downloading job on its candidate, recorded as the winner', async () => {
    await queue('high')
    const claimed = (await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT))!
    await updateLeasedDownloadJob(
      database.db,
      { jobId: claimed.id, leaseToken: claimed.leaseToken! },
      { attempts: 1 },
    )
    const raised = await raiseDownloadJobMode(
      database.db,
      claimed.id,
      'wait_for_quality',
    )
    expect(raised).toMatchObject({
      mode: 'wait_for_quality',
      status: 'downloading',
      candidates: CANDIDATES,
      raceWinner: 1,
    })
  })
})

describe('claimNextDownloadJob', () => {
  it('hands out a Play now job ahead of an older high-priority job', async () => {
    await queue('high')
    const asap = await queue('low', { mode: 'asap' })
    const first = await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT)
    expect(first?.id).toBe(asap.id)
  })

  it('claims Wait for quality in the same tier as Play now, ahead of an older When ready job', async () => {
    await queue('high')
    const asap = await queue('medium', { mode: 'asap' })
    const quality = await queue('high', { mode: 'wait_for_quality' })
    const first = await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT)
    const second = await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT)
    expect(first?.id).toBe(quality.id)
    expect(second?.id).toBe(asap.id)
  })

  it('hands out the highest priority first, then the oldest, skipping jobs without candidates', async () => {
    await queue('high', { withCandidates: false })
    const oldLow = await queue('low')
    const medium = await queue('medium')
    await queue('low')

    const first = await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT)
    const second = await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT)
    expect(first?.id).toBe(medium.id)
    expect(second?.id).toBe(oldLow.id)
    expect(first).toMatchObject({
      status: 'downloading',
      leaseExpiresAt: LEASE_EXPIRES_AT,
    })
    expect(first?.leaseToken).toBeTruthy()
  })

  it('hands out a job with no requests, an upgrade, after every job a viewer asked for', async () => {
    const upgrade = await queue('high')
    const requested = await queue('low')
    const viewerId = randomUUID()
    await database.db
      .insert(user)
      .values({
        id: viewerId,
        name: 'Viewer',
        email: `${viewerId}@example.com`,
      })
    await database.db
      .insert(cinemaRequests)
      .values({ userId: viewerId, jobId: requested.id, priority: 'low' })

    const first = await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT)
    const second = await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT)
    expect(first?.id).toBe(requested.id)
    expect(second?.id).toBe(upgrade.id)
  })

  it('never gives the same job to two concurrent claims', async () => {
    await queue('high')
    await queue('high')
    const claims = await Promise.all(
      Array.from({ length: 4 }, () =>
        claimNextDownloadJob(database.db, LEASE_EXPIRES_AT),
      ),
    )
    const ids = claims.flatMap((c) => (c ? [c.id] : []))
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
  })

  it('marks exactly one job downloading per claim', async () => {
    for (let i = 0; i < 5; i++) {
      await queue('low')
    }
    const first = await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT)
    const second = await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT)
    const rows = await database.db.select().from(cinemaDownloadJobs)
    const downloading = rows.filter((r) => r.status === 'downloading')
    expect(downloading.map((r) => r.id).sort()).toEqual(
      [first!.id, second!.id].sort(),
    )
    expect(rows.filter((r) => r.status === 'queued')).toHaveLength(3)
    expect(first!.leaseToken).not.toBe(second!.leaseToken)
  })

  it('returns null when nothing is waiting', async () => {
    expect(await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT)).toBeNull()
  })

  it('skips when_ready jobs when relayOnly is set', async () => {
    await queue('high', { mode: 'when_ready' })
    expect(
      await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT, {
        relayOnly: true,
      }),
    ).toBeNull()
    const asap = await queue('low', { mode: 'asap' })
    const quality = await queue('low', { mode: 'wait_for_quality' })
    const claimed = await Promise.all([
      claimNextDownloadJob(database.db, LEASE_EXPIRES_AT, { relayOnly: true }),
      claimNextDownloadJob(database.db, LEASE_EXPIRES_AT, { relayOnly: true }),
    ])
    expect(claimed.map((c) => c?.id).sort()).toEqual(
      [asap.id, quality.id].sort(),
    )
  })
})

describe('releaseLeasedDownloadJob', () => {
  it('returns a leased job to queued with candidates and attempts intact', async () => {
    await queue('high')
    const claimed = (await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT))!
    await updateLeasedDownloadJob(
      database.db,
      { jobId: claimed.id, leaseToken: claimed.leaseToken! },
      { downloadedBytes: 1234n, totalBytes: 5000n },
    )

    const released = await releaseLeasedDownloadJob(database.db, {
      jobId: claimed.id,
      leaseToken: claimed.leaseToken!,
    })
    expect(released).toMatchObject({
      id: claimed.id,
      status: 'queued',
      leaseToken: null,
      leaseExpiresAt: null,
      downloadedBytes: 0n,
      totalBytes: null,
      attempts: 0,
      candidates: CANDIDATES,
    })

    expect(
      await releaseLeasedDownloadJob(database.db, {
        jobId: claimed.id,
        leaseToken: claimed.leaseToken!,
      }),
    ).toBeNull()
  })
})

describe('updateLeasedDownloadJob', () => {
  it('records progress only for the current lease holder', async () => {
    await queue('high')
    const claimed = (await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT))!

    const updated = await updateLeasedDownloadJob(
      database.db,
      { jobId: claimed.id, leaseToken: claimed.leaseToken! },
      { downloadedBytes: 500n, totalBytes: 1000n },
    )
    expect(updated).toMatchObject({ downloadedBytes: 500n, totalBytes: 1000n })

    expect(
      await updateLeasedDownloadJob(
        database.db,
        { jobId: claimed.id, leaseToken: randomUUID() },
        { downloadedBytes: 900n },
      ),
    ).toBeNull()
    expect(
      await updateLeasedDownloadJob(
        database.db,
        { jobId: 'not-a-uuid', leaseToken: 'nope' },
        { downloadedBytes: 900n },
      ),
    ).toBeNull()
  })

  it('refuses a job that was cancelled under the lease', async () => {
    await queue('high')
    const claimed = (await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT))!
    await database.db
      .update(cinemaDownloadJobs)
      .set({ status: 'cancelled' })
      .where(eq(cinemaDownloadJobs.id, claimed.id))
    expect(
      await updateLeasedDownloadJob(
        database.db,
        { jobId: claimed.id, leaseToken: claimed.leaseToken! },
        { status: 'ready' },
      ),
    ).toBeNull()
  })
})
