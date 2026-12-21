import { randomUUID } from 'node:crypto'
import { REDOWNLOAD_RUNNING_CAP } from '#/data/cinema/download-job/constants.js'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import type {
  DownloadJobRow,
  NewDownloadJob,
} from '#/data/cinema/download-job/types.js'
import {
  claimQueuedDownloadJob,
  clearQueuedSiblingCandidates,
  holdQueuedDownloadJobForStorage,
  lockNextQueuedDownloadJob,
  raiseDownloadJobPriority,
  raiseDownloadJobToRelayMode,
  releaseLeasedDownloadJob,
  updateLeasedDownloadJob,
} from '#/data/cinema/download-job/update-download-job.js'
import {
  cinemaDownloadJobs,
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

const NOW = new Date('2029-01-01T00:00:00Z')

let database: TestDatabase
let nextMovieId = 1

// Locks and claims the next job the way the claim RPC does, without its room check.
async function claimNextDownloadJob(
  db: TestDatabase['db'],
  leaseExpiresAt: Date,
  options: { relayOnly?: boolean; now?: Date } = {},
): Promise<DownloadJobRow | null> {
  return db.transaction(async (tx) => {
    const next = await lockNextQueuedDownloadJob(tx, {
      now: options.now ?? NOW,
      relayOnly: options.relayOnly,
    })
    return next && claimQueuedDownloadJob(tx, next.id, leaseExpiresAt)
  })
}

async function queue(
  priority: NewDownloadJob['priority'],
  options: {
    withCandidates?: boolean
    mode?: NewDownloadJob['mode']
    kind?: NewDownloadJob['kind']
  } = {},
): Promise<DownloadJobRow> {
  const row = await createDownloadJobIfNoneActive(database.db, {
    target: { kind: 'movie', tmdbMovieId: nextMovieId++ },
    displayTitle: 'Movie',
    kind: options.kind,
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

describe('raiseDownloadJobToRelayMode', () => {
  it('clears a queued job so its candidates are chosen again for Play now', async () => {
    const job = await queue('low')
    await database.db
      .update(cinemaDownloadJobs)
      .set({ leaseExpirations: 2 })
      .where(eq(cinemaDownloadJobs.id, job.id))
    const raised = await raiseDownloadJobToRelayMode(
      database.db,
      job.id,
      'asap',
    )
    expect(raised).toMatchObject({
      mode: 'asap',
      candidates: null,
      attempts: 0,
      leaseExpirations: 0,
      raceWinner: null,
    })
    expect(
      await raiseDownloadJobToRelayMode(database.db, job.id, 'asap'),
    ).toBeNull()
  })

  it('keeps the first relay mode a job gets', async () => {
    const quality = await queue('low')
    expect(
      await raiseDownloadJobToRelayMode(
        database.db,
        quality.id,
        'wait_for_quality',
      ),
    ).toMatchObject({ mode: 'wait_for_quality', candidates: null })
    expect(
      await raiseDownloadJobToRelayMode(database.db, quality.id, 'asap'),
    ).toBeNull()

    const asap = await queue('low', { mode: 'asap' })
    expect(
      await raiseDownloadJobToRelayMode(
        database.db,
        asap.id,
        'wait_for_quality',
      ),
    ).toBeNull()
  })

  it('keeps a downloading job on its candidate, recorded as the winner', async () => {
    await queue('high')
    const claimed = (await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT))!
    await updateLeasedDownloadJob(
      database.db,
      { jobId: claimed.id, leaseToken: claimed.leaseToken! },
      { attempts: 1 },
    )
    const raised = await raiseDownloadJobToRelayMode(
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

describe('lockNextQueuedDownloadJob and claimQueuedDownloadJob', () => {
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

  it('hands out requests, then upgrades, then re-downloads, whatever their priority', async () => {
    const redownload = await queue('high', { kind: 'redownload' })
    const upgrade = await queue('high', { kind: 'upgrade' })
    const request = await queue('low')

    const claimed = []
    for (let i = 0; i < 3; i++) {
      claimed.push(await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT))
    }
    expect(claimed.map((row) => row?.id)).toEqual([
      request.id,
      upgrade.id,
      redownload.id,
    ])
  })

  it('claims no re-download once the cap of running re-downloads is reached', async () => {
    for (let i = 0; i < REDOWNLOAD_RUNNING_CAP + 1; i++) {
      await queue('low', { kind: 'redownload' })
    }
    const running: DownloadJobRow[] = []
    for (let i = 0; i < REDOWNLOAD_RUNNING_CAP; i++) {
      running.push((await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT))!)
    }
    expect(running.map((row) => row.kind)).toEqual(
      Array(REDOWNLOAD_RUNNING_CAP).fill('redownload'),
    )
    expect(await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT)).toBeNull()

    // Other kinds still go out.
    const upgrade = await queue('low', { kind: 'upgrade' })
    expect(
      (await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT))?.id,
    ).toBe(upgrade.id)

    // A finished re-download frees its place.
    await database.db
      .update(cinemaDownloadJobs)
      .set({ status: 'ready' })
      .where(eq(cinemaDownloadJobs.id, running[0]!.id))
    expect(
      await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT),
    ).toMatchObject({ kind: 'redownload', status: 'downloading' })
  })

  it('hands out a season queued at once in season and episode order, after older titles', async () => {
    const older = await queue('high')
    // One transaction, as a season request queues its episodes, so they share a created time.
    await database.db.transaction(async (tx) => {
      for (const [seasonNumber, episodeNumber] of [
        [2, 1],
        [1, 3],
        [1, 1],
        [1, 2],
      ] as const) {
        await createDownloadJobIfNoneActive(tx, {
          target: {
            kind: 'episode',
            tmdbSeriesId: 7,
            seasonNumber,
            episodeNumber,
          },
          displayTitle: 'Series',
          priority: 'high',
          mode: 'when_ready',
          candidates: CANDIDATES,
        })
      }
    })

    const claimed = []
    for (let i = 0; i < 5; i++) {
      claimed.push(await claimNextDownloadJob(database.db, LEASE_EXPIRES_AT))
    }
    expect(claimed[0]?.id).toBe(older.id)
    expect(
      claimed
        .slice(1)
        .map((row) => `S${row?.seasonNumber}E${row?.episodeNumber}`),
    ).toEqual(['S1E1', 'S1E2', 'S1E3', 'S2E1'])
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

describe('clearQueuedSiblingCandidates', () => {
  const SERIES_ID = 1396
  const OTHER_SERIES_ID = 1399

  function torrent(hexChar: string): StoredCandidate {
    return {
      sourceId: randomUUID(),
      sourceName: 'Torrentio',
      streamTitle: `Pack ${hexChar}`,
      transport: 'bittorrent',
      infoHash: hexChar.repeat(40),
    }
  }

  async function queueEpisode(options: {
    tmdbSeriesId?: number
    seasonNumber: number
    episodeNumber: number
    candidates: StoredCandidate[] | null
    attempts?: number
    status?: 'queued' | 'downloading' | 'ready'
    kind?: 'redownload'
  }): Promise<DownloadJobRow> {
    const [row] = await database.db
      .insert(cinemaDownloadJobs)
      .values({
        tmdbSeriesId: options.tmdbSeriesId ?? SERIES_ID,
        seasonNumber: options.seasonNumber,
        episodeNumber: options.episodeNumber,
        displayTitle: 'Breaking Bad',
        priority: 'medium',
        mode: 'when_ready',
        status: options.status ?? 'queued',
        candidates: options.candidates,
        attempts: options.attempts ?? 0,
        ...(options.kind ? { kind: options.kind } : {}),
      })
      .returning()
    return row!
  }

  async function byId(id: string): Promise<DownloadJobRow> {
    const [row] = await database.db
      .select()
      .from(cinemaDownloadJobs)
      .where(eq(cinemaDownloadJobs.id, id))
    return row!
  }

  it('clears queued same-season siblings referencing the failed info hash and skips non-matching or downloading jobs', async () => {
    const badHash = 'a'.repeat(40)
    const ep1 = await queueEpisode({
      seasonNumber: 1,
      episodeNumber: 1,
      candidates: [torrent('a'), torrent('b')],
    })
    const ep2 = await queueEpisode({
      seasonNumber: 1,
      episodeNumber: 2,
      candidates: [torrent('A'), torrent('b')],
    })
    const ep3 = await queueEpisode({
      seasonNumber: 1,
      episodeNumber: 3,
      candidates: [torrent('c')],
    })
    const ep4Downloading = await queueEpisode({
      seasonNumber: 1,
      episodeNumber: 4,
      candidates: [torrent('a')],
      status: 'downloading',
    })
    const ep5AlreadyPast = await queueEpisode({
      seasonNumber: 1,
      episodeNumber: 5,
      candidates: [torrent('a'), torrent('c')],
      attempts: 1,
    })
    const season2 = await queueEpisode({
      seasonNumber: 2,
      episodeNumber: 1,
      candidates: [torrent('a')],
    })
    const otherSeries = await queueEpisode({
      tmdbSeriesId: OTHER_SERIES_ID,
      seasonNumber: 1,
      episodeNumber: 1,
      candidates: [torrent('a')],
    })

    const cleared = await clearQueuedSiblingCandidates(database.db, {
      tmdbSeriesId: SERIES_ID,
      seasonNumber: 1,
      failedInfoHashes: [badHash],
      excludeJobId: ep1.id,
    })

    expect(cleared).toEqual([ep2.id])
    expect((await byId(ep2.id)).candidates).toBeNull()
    expect((await byId(ep1.id)).candidates).not.toBeNull()
    expect((await byId(ep3.id)).candidates).not.toBeNull()
    expect((await byId(ep4Downloading.id)).candidates).not.toBeNull()
    expect((await byId(ep5AlreadyPast.id)).candidates).not.toBeNull()
    expect((await byId(season2.id)).candidates).not.toBeNull()
    expect((await byId(otherSeries.id)).candidates).not.toBeNull()
  })

  it('drops only the failed releases from a queued re-download, so it keeps its own target', async () => {
    const failedPack = await queueEpisode({
      seasonNumber: 1,
      episodeNumber: 1,
      candidates: [torrent('a')],
    })
    const redownload = await queueEpisode({
      seasonNumber: 1,
      episodeNumber: 2,
      candidates: [torrent('c'), torrent('a'), torrent('b')],
      attempts: 1,
      kind: 'redownload',
    })
    const emptied = await queueEpisode({
      seasonNumber: 1,
      episodeNumber: 3,
      candidates: [torrent('a')],
      kind: 'redownload',
    })

    const changed = await clearQueuedSiblingCandidates(database.db, {
      tmdbSeriesId: SERIES_ID,
      seasonNumber: 1,
      failedInfoHashes: ['a'.repeat(40)],
      excludeJobId: failedPack.id,
    })

    expect(changed.sort()).toEqual([redownload.id, emptied.id].sort())
    expect(await byId(redownload.id)).toMatchObject({
      attempts: 1,
      candidates: [torrent('c'), torrent('b')].map((c) =>
        expect.objectContaining({ infoHash: c.infoHash }),
      ),
    })
    // With nothing left to try, the next claim ends it.
    expect((await byId(emptied.id)).candidates).toEqual([])
  })

  it('clears matching queued episodes across all seasons when seasonNumber is null', async () => {
    const ep1 = await queueEpisode({
      seasonNumber: 1,
      episodeNumber: 1,
      candidates: [torrent('e')],
    })
    const ep2 = await queueEpisode({
      seasonNumber: 1,
      episodeNumber: 2,
      candidates: [torrent('e')],
    })
    const s2Ep1 = await queueEpisode({
      seasonNumber: 2,
      episodeNumber: 1,
      candidates: [torrent('e')],
    })
    const otherSeries = await queueEpisode({
      tmdbSeriesId: OTHER_SERIES_ID,
      seasonNumber: 2,
      episodeNumber: 1,
      candidates: [torrent('e')],
    })

    const cleared = await clearQueuedSiblingCandidates(database.db, {
      tmdbSeriesId: SERIES_ID,
      seasonNumber: null,
      failedInfoHashes: ['e'.repeat(40)],
      excludeJobId: ep1.id,
    })

    expect(cleared.sort()).toEqual([ep2.id, s2Ep1.id].sort())
    expect((await byId(ep2.id)).candidates).toBeNull()
    expect((await byId(s2Ep1.id)).candidates).toBeNull()
    expect((await byId(otherSeries.id)).candidates).not.toBeNull()
  })
})
