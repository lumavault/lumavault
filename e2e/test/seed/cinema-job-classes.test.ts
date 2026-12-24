import {
  DownloadJobKind,
  DownloadJobStatus,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { scenarios } from '#/seed/index'
import { signInSuperAdmin } from '#/seed/session'
import { startSeedStack, type SeedStack } from '#test/support/seed-stack'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

describe('cinema-job-classes seed scenario', () => {
  let stack: SeedStack

  beforeAll(async () => {
    stack = await startSeedStack('jobclasses')
  }, 180_000)

  afterAll(async () => {
    await stack?.close()
  }, 60_000)

  it('adds a job of each class and two live ones, and a second run changes nothing', async () => {
    await scenarios['cinema-job-classes'](stack.ctx)
    await scenarios['cinema-job-classes'](stack.ctx)

    const { cinemaSources } = await signInSuperAdmin(stack.ctx)
    const { jobs } = await cinemaSources.listDownloadJobs({})
    expect(jobs.map((job) => job.status).sort()).toEqual([
      DownloadJobStatus.QUEUED,
      DownloadJobStatus.DOWNLOADING,
      ...Array(4).fill(DownloadJobStatus.CANCELLED),
    ])
    expect(jobs.map((job) => job.kind).sort()).toEqual([
      ...Array(4).fill(DownloadJobKind.REQUEST),
      DownloadJobKind.UPGRADE,
      DownloadJobKind.REDOWNLOAD,
    ])
    // Each job says what it was after, and a request names who asked.
    expect(jobs.every((job) => job.targetPreset !== 0)).toBe(true)
    expect(
      jobs
        .filter((job) => job.kind === DownloadJobKind.REQUEST)
        .map((job) => job.requesterNames),
    ).toEqual(Array(4).fill(['Seed Admin']))

    // The two automatic kinds have a stored copy, whose runtime their offers are sized by.
    const db = new pg.Client({ connectionString: stack.ctx.databaseUrl })
    await db.connect()
    try {
      const copies = async () =>
        (
          await db.query(
            `select m.tmdb_id, f.matched_preset, f.duration_ms::int as duration_ms
             from cinema.media_files f join cinema.movies m on m.id = f.movie_id
             order by m.tmdb_id`,
          )
        ).rows
      const seeded = [
        { tmdb_id: 27205, matched_preset: '1080p', duration_ms: 148 * 60_000 },
        { tmdb_id: 157336, matched_preset: '4k', duration_ms: 169 * 60_000 },
      ]
      expect(await copies()).toEqual(seeded)

      // A stack seeded before the copies existed has the jobs but lacks a copy, and gets it.
      await db.query(
        `delete from cinema.media_files where movie_id in
           (select id from cinema.movies where tmdb_id = 27205)`,
      )
      await db.query('delete from cinema.movies where tmdb_id = 27205')
      await scenarios['cinema-job-classes'](stack.ctx)
      expect(await copies()).toEqual(seeded)
      expect((await cinemaSources.listDownloadJobs({})).jobs).toHaveLength(6)
    } finally {
      await db.end()
    }
  }, 240_000)
})
