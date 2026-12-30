import { DownloadFailureKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { getDownloadJobEvents } from '#/data/cinema/download-job-event/get-download-job-event.js'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import { releaseTimeForAirDate } from '#/data/cinema/download-job/release.js'
import type {
  DownloadJobRow,
  DownloadTarget,
} from '#/data/cinema/download-job/types.js'
import {
  claimQueuedDownloadJob,
  lockNextQueuedDownloadJob,
  setQueuedDownloadJobAudio,
} from '#/data/cinema/download-job/update-download-job.js'
import {
  markDownloadJobUnavailable,
  setDownloadJobCandidates,
} from '#/data/cinema/download-job/update-unranked-download-job.js'
import { updateQualitySettings } from '#/data/cinema/quality-settings/update-quality-settings.js'
import {
  recordReleaseFailure,
  recordReleaseSuccess,
} from '#/data/cinema/release-history/upsert-release-history.js'
import { createSource } from '#/data/cinema/source/create-source.js'
import { setSourceEnabled } from '#/data/cinema/source/update-source.js'
import { cinemaQualitySettings } from '#/db/schemas/cinema/quality.js'
import { cinemaReleaseHistory } from '#/db/schemas/cinema/release-history.js'
import {
  cinemaDownloadJobs,
  type StoredCandidate,
} from '#/db/schemas/cinema/requests.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import {
  AddonError,
  type AddonCandidate,
  type AddonClient,
} from '#/lib/addons/index.js'
import {
  createTmdbClient,
  type TmdbMovieDetails,
  type TmdbSeriesDetails,
} from '#/lib/tmdb/index.js'
import {
  LEASE_EXPIRED_ERROR,
  MAX_LEASE_EXPIRATIONS,
} from '#/routers/cinema-sources/constants.js'
import {
  loadModules,
  workerDefinitions,
  type ModuleContext,
} from '#/server/modules.js'
import { failDownloadAttempt } from '#/services/cinema-sources/index.js'
import {
  chooseCandidatesForJob,
  chooseCandidatesForQueuedJobs,
  CINEMA_SOURCES_JOBS_WORKER_ID,
  EPISODE_GONE_REASON,
  NO_ACCEPTABLE_CANDIDATE_REASON,
  NO_LOOKUP_REASON,
} from '#/workers/cinema-sources-jobs/index.js'
import { createTestContext } from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

// TMDB IDs the fake TMDB client knows. Anything else has no IMDb ID.
const MOVIE_TMDB_ID = 603
const SERIES_TMDB_ID = 1396
const UNKNOWN_TMDB_ID = 999

const ALPHA_URL = 'https://alpha.example/manifest.json'
const BETA_URL = 'https://beta.example/manifest.json'

function candidate(
  label: string,
  overrides: Partial<AddonCandidate> = {},
): AddonCandidate {
  return {
    source: { kind: 'url', url: `https://cdn.example/${label}.mkv` },
    label,
    filename: null,
    resolution: '1080p',
    releaseType: 'web',
    upscaled: false,
    is3d: false,
    languages: [],
    multiAudio: false,
    titleMatch: true,
    videoCodec: null,
    audioCodec: null,
    container: null,
    hdr: null,
    sizeBytes: null,
    sizeScope: null,
    seeders: null,
    packScope: null,
    releaseGroup: null,
    bingeGroup: null,
    ...overrides,
  }
}

function torrent(
  label: string,
  seeders: number,
  overrides: Partial<AddonCandidate> = {},
): AddonCandidate {
  return candidate(label, {
    source: {
      kind: 'torrent',
      infoHash: label.padEnd(40, '0').slice(0, 40),
      fileIndex: 2,
      trackers: ['udp://tracker.example:1337'],
    },
    seeders,
    sizeBytes: 2_000_000_000,
    ...overrides,
  })
}

// What each fake add-on answers, by manifest URL. An Error is thrown instead.
let streams: Map<string, AddonCandidate[] | Error>
// Runs while an add-on is asked, to change the job mid-pass.
let onAsk: (() => Promise<void>) | null
// When set, every add-on fails for episodes while still answering for movies.
let seriesDown: boolean
// How many times add-ons were asked, by kind of title.
let asks: { movie: number; series: number }
// The air date TMDB gives every episode of the series right now.
let episodeAirDate: string | null
// The original language TMDB gives for every movie and every series.
let movieLanguage: string
let seriesLanguage: string

const fakeAddons: AddonClient = {
  async getManifest() {
    throw new Error('not used')
  },
  async getStreams(manifestUrl, target) {
    await onAsk?.()
    asks[target.kind] += 1
    if (seriesDown && target.kind === 'series') {
      throw new AddonError('unavailable', 'down')
    }
    const answer = streams.get(manifestUrl) ?? []
    if (answer instanceof Error) {
      throw answer
    }
    return answer
  },
  async getSeriesEpisodes() {
    return []
  },
}

let database: TestDatabase
let ctx: ModuleContext

function movieDetails(): TmdbMovieDetails {
  return {
    tmdbId: MOVIE_TMDB_ID,
    title: 'The Matrix',
    overview: '',
    releaseYear: 1999,
    releaseDate: '1999-03-31',
    runtimeMinutes: 136,
    posterPath: null,
    backdropPath: null,
    originalLanguage: null,
  }
}

function seriesDetails(): TmdbSeriesDetails {
  return {
    tmdbId: SERIES_TMDB_ID,
    title: 'Breaking Bad',
    overview: '',
    firstAirYear: 2008,
    status: null,
    nextEpisodeToAir: null,
    posterPath: null,
    backdropPath: null,
    originalLanguage: null,
    seasons: [],
  }
}

async function queue(
  target: DownloadTarget,
  mode: DownloadJobRow['mode'] = 'when_ready',
): Promise<DownloadJobRow> {
  const row = await createDownloadJobIfNoneActive(database.db, {
    target,
    displayTitle: 'Title',
    priority: 'high',
    mode,
  })
  return row!
}

// The job's events as kind and details, oldest first.
async function eventsOf(jobId: string) {
  return (await getDownloadJobEvents(database.db, jobId)).map((e) => ({
    kind: e.event.kind,
    details: e.event.details,
  }))
}

async function claimNext(leaseExpiresAt: Date): Promise<DownloadJobRow | null> {
  return database.db.transaction(async (tx) => {
    const next = await lockNextQueuedDownloadJob(tx, { now: leaseExpiresAt })
    return next && claimQueuedDownloadJob(tx, next.id, leaseExpiresAt)
  })
}

async function readJob(id: string): Promise<DownloadJobRow> {
  const [row] = await database.db
    .select()
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.id, id))
  return row!
}

beforeAll(async () => {
  const tmdb = {
    ...createTmdbClient({ apiKey: 'unused' }),
    async getMovieImdbId(id: number) {
      return id === MOVIE_TMDB_ID ? 'tt0133093' : null
    },
    async getSeriesImdbId(id: number) {
      return id === SERIES_TMDB_ID ? 'tt0903747' : null
    },
    async getMovie(id: number) {
      return id === MOVIE_TMDB_ID ? movieDetails() : null
    },
    async getSeries(id: number) {
      return id === SERIES_TMDB_ID ? seriesDetails() : null
    },
    async getSeason(id: number, seasonNumber: number) {
      return id === SERIES_TMDB_ID
        ? {
            tmdbSeriesId: id,
            seasonNumber,
            episodes: [1, 2].map((episodeNumber) => ({
              tmdbId: episodeNumber,
              episodeNumber,
              title: `Episode ${episodeNumber}`,
              overview: '',
              airDate: episodeAirDate,
              runtimeMinutes: 45,
              stillPath: null,
            })),
          }
        : null
    },
    async getMovieOriginalLanguage() {
      return movieLanguage
    },
    async getSeriesOriginalLanguage() {
      return seriesLanguage
    },
  }
  database = await createTestDatabase()
  ctx = createTestContext(database, { tmdb, addons: fakeAddons })
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  streams = new Map()
  onAsk = null
  seriesDown = false
  asks = { movie: 0, series: 0 }
  episodeAirDate = null
  movieLanguage = 'ja'
  seriesLanguage = 'en'
  await database.db.delete(cinemaDownloadJobs)
  await database.db.delete(cinemaReleaseHistory)
  await database.db.delete(cinemaSources)
  await database.db.delete(cinemaQualitySettings)
  await createSource(ctx.db, { manifestUrl: ALPHA_URL, name: 'Alpha' })
  await createSource(ctx.db, { manifestUrl: BETA_URL, name: 'Beta' })
})

describe('chooseCandidatesForQueuedJobs', () => {
  it('stores the top three candidates from two add-ons, best first', async () => {
    streams.set(ALPHA_URL, [
      candidate('alpha-720p', { resolution: '720p' }),
      candidate('alpha-cam', { releaseType: 'cam', resolution: null }),
    ])
    streams.set(BETA_URL, [
      torrent('beta-few', 10),
      torrent('beta-many', 50),
      torrent('beta-other-film', 90, { titleMatch: false }),
      torrent('beta-french-dub', 99, { languages: ['fr'] }),
      torrent('beta-480p', 200, { resolution: '480p' }),
    ])
    const job = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })

    const summary = await chooseCandidatesForQueuedJobs(ctx)

    expect(summary).toMatchObject({ ranked: 1, unavailable: 0, waiting: 0 })
    const stored = (await readJob(job.id)).candidates!
    expect(stored.map((c) => c.streamTitle)).toEqual([
      'beta-many',
      'beta-few',
      'alpha-720p',
    ])
    expect(stored[0]).toMatchObject({
      sourceName: 'Beta',
      transport: 'bittorrent',
      infoHash: 'beta-many'.padEnd(40, '0'),
      fileIndex: 2,
      trackers: ['udp://tracker.example:1337'],
      resolutionHeight: 1080,
      sizeBytes: 2_000_000_000,
      seeders: 50,
    })
    expect(stored[2]).toMatchObject({
      sourceName: 'Alpha',
      transport: 'https',
      httpsUrl: 'https://cdn.example/alpha-720p.mkv',
      resolutionHeight: 720,
    })
    expect((await readJob(job.id)).status).toBe('queued')
  })

  it('records every offer with its verdict and each failed source in one ranked event', async () => {
    streams.set(ALPHA_URL, [
      candidate('good-a', { sizeBytes: 3_000_000_000 }),
      candidate('cam', { releaseType: 'cam', resolution: null }),
      candidate('good-b'),
      candidate('good-c'),
      candidate('good-d'),
    ])
    streams.set(BETA_URL, new AddonError('timeout', 'slow'))
    const job = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })

    expect((await chooseCandidatesForQueuedJobs(ctx)).ranked).toBe(1)

    const events = await eventsOf(job.id)
    expect(events).toHaveLength(1)
    expect(events[0]!.kind).toBe('ranked')
    const details = events[0]!.details as {
      mode: string
      candidates: Array<{
        candidate: Record<string, unknown>
        verdict: Record<string, unknown>
      }>
      fallbackUsed?: boolean
      sourceErrors: unknown[]
    }
    expect(details.mode).toBe('REQUEST_MODE_WHEN_READY')
    expect(details.fallbackUsed).toBeUndefined()
    expect(details.candidates).toHaveLength(5)
    const verdictOf = (title: string) =>
      details.candidates.find((c) => c.candidate.streamTitle === title)!.verdict
    expect(
      details.candidates.find((c) => c.candidate.streamTitle === 'good-a')!
        .candidate,
    ).toEqual({
      sourceId: expect.any(String),
      sourceName: 'Alpha',
      streamTitle: 'good-a',
      transport: 'SOURCE_TRANSPORT_HTTPS',
      resolutionHeight: 1080,
      sizeBytes: '3000000000',
    })
    expect(verdictOf('cam')).toEqual({
      outcome: 'CANDIDATE_OUTCOME_DROPPED',
      dropReason: 'CANDIDATE_DROP_REASON_RELEASE_TYPE',
    })
    const outcomes = details.candidates
      .map((c) => c.verdict)
      .filter((v) => v.outcome !== 'CANDIDATE_OUTCOME_DROPPED')
    expect(outcomes).toEqual([
      { outcome: 'CANDIDATE_OUTCOME_KEPT', rank: 0 },
      { outcome: 'CANDIDATE_OUTCOME_KEPT', rank: 1 },
      { outcome: 'CANDIDATE_OUTCOME_KEPT', rank: 2 },
      { outcome: 'CANDIDATE_OUTCOME_NOT_STORED', rank: 3 },
    ])
    expect(details.sourceErrors).toEqual([
      {
        sourceId: expect.any(String),
        sourceName: 'Beta',
        error: 'slow',
      },
    ])
  })

  it('ranks an episode job against the series original language', async () => {
    streams.set(ALPHA_URL, [
      candidate('spanish', { languages: ['es'] }),
      candidate('english', { languages: ['en'] }),
    ])
    const job = await queue({
      kind: 'episode',
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: 1,
      episodeNumber: 2,
    })

    await chooseCandidatesForQueuedJobs(ctx)

    const row = await readJob(job.id)
    expect(row.candidates!.map((c) => c.streamTitle)).toEqual(['english'])
    expect(row.originalLanguage).toBe('en')
  })

  it('puts both languages ahead of 4K for an episode but not for a movie', async () => {
    seriesLanguage = 'ja'
    streams.set(ALPHA_URL, [
      torrent('4k-japanese', 60, { languages: ['ja'], resolution: '2160p' }),
      torrent('1080p-dual', 10, { multiAudio: true }),
    ])
    await updateQualitySettings(ctx.db, {
      whenReadyPreset: '4k',
      upgradePreset: '4k',
    })
    const episode = await queue({
      kind: 'episode',
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: 1,
      episodeNumber: 2,
    })
    const movie = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })

    await chooseCandidatesForQueuedJobs(ctx)

    const titles = async (id: string) =>
      (await readJob(id)).candidates!.map((c) => c.streamTitle)
    expect(await titles(episode.id)).toEqual(['1080p-dual', '4k-japanese'])
    expect(await titles(movie.id)).toEqual(['4k-japanese', '1080p-dual'])
  })

  it('downloads RRR in Telugu when no release has the Hindi it is set to', async () => {
    movieLanguage = 'te'
    streams.set(ALPHA_URL, [
      torrent('english-a', 900, { languages: ['en'] }),
      torrent('english-b', 800, { languages: ['en'] }),
      torrent('english-c', 700, { languages: ['en'] }),
      torrent('telugu', 60, { languages: ['te'] }),
    ])
    const job = await createDownloadJobIfNoneActive(database.db, {
      target: { kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID },
      displayTitle: 'RRR',
      priority: 'high',
      mode: 'when_ready',
      audioLanguage: 'hi',
    })
    await chooseCandidatesForQueuedJobs(ctx)
    expect(
      (await readJob(job!.id)).candidates!.map((c) => c.streamTitle),
    ).toEqual(['english-a', 'english-b', 'english-c'])

    let row = await claimNext(new Date(Date.now() + 60_000))
    for (let attempt = 0; attempt < 3; attempt++) {
      const outcome = await database.db.transaction((tx) =>
        failDownloadAttempt(tx, row!, {
          details: {
            error: 'no Hindi audio track',
            kind: DownloadFailureKind.WRONG_AUDIO,
          },
          recordRelease: false,
        }),
      )
      row = outcome.kind === 'next' ? outcome.row : null
    }
    await chooseCandidatesForQueuedJobs(ctx)

    const claimed = await claimNext(new Date(Date.now() + 60_000))
    expect(claimed).toMatchObject({
      id: job!.id,
      audioLanguage: 'te',
      audioCheck: true,
    })
    expect(claimed!.candidates![0]!.streamTitle).toBe('telugu')
  })

  it('ranks a Play now job with the watchable floor, ahead of Download jobs', async () => {
    streams.set(ALPHA_URL, [
      candidate('https-link'),
      torrent('mkv-many', 80),
      torrent('mp4-few', 5, {
        container: 'mp4',
        videoCodec: 'h264',
        audioCodec: 'aac',
      }),
      torrent('hevc', 90, { videoCodec: 'hevc' }),
      // Too small for the movie's 136 minutes, so only the runtime from TMDB rules it out.
      torrent('tiny', 99, { sizeBytes: 100_000_000 }),
    ])
    const whenReady = await queue({ kind: 'movie', tmdbMovieId: 604 })
    const asap = await queue(
      { kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID },
      'asap',
    )

    const summary = await chooseCandidatesForQueuedJobs(ctx, { batchSize: 1 })

    expect(summary.ranked).toBe(1)
    expect((await readJob(whenReady.id)).candidates).toBeNull()
    const ranked = await readJob(asap.id)
    expect(ranked.candidates!.map((c) => c.streamTitle)).toEqual([
      'mp4-few',
      'mkv-many',
    ])
    expect(ranked.targetPreset).toBe('play_now')
  })

  it('ranks a Download job by the preset the Super-Admin saved', async () => {
    streams.set(ALPHA_URL, [
      torrent('torrent-1080p', 50),
      torrent('torrent-720p', 10, { resolution: '720p' }),
    ])
    const before = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })
    await chooseCandidatesForQueuedJobs(ctx)
    expect(
      (await readJob(before.id)).candidates!.map((c) => c.streamTitle),
    ).toEqual(['torrent-1080p', 'torrent-720p'])
    await database.db.delete(cinemaDownloadJobs)

    await updateQualitySettings(ctx.db, {
      whenReadyPreset: '720p',
      upgradePreset: '4k',
    })
    const after = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })
    await chooseCandidatesForQueuedJobs(ctx)

    const ranked = await readJob(after.id)
    expect(ranked.candidates!.map((c) => c.streamTitle)).toEqual([
      'torrent-720p',
      'torrent-1080p',
    ])
    // The preset is saved on the job, so a later settings change leaves its history true.
    expect(ranked.targetPreset).toBe('720p')
  })

  it("drops a ranking made for a language the job's title no longer has", async () => {
    const job = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })
    await setQueuedDownloadJobAudio(database.db, job.id, 'hi', {
      rankAgain: true,
    })
    const store = (audioLanguage: string | null) =>
      setDownloadJobCandidates(
        database.db,
        job.id,
        { mode: 'when_ready', audioLanguage },
        {
          candidates: [],
          targetPreset: '4k',
          originalLanguage: 'ja',
          firstOfferedAt: new Date(),
        },
      )
    expect(await store(null)).toBeNull()
    expect(
      await markDownloadJobUnavailable(
        database.db,
        job.id,
        { mode: 'when_ready', audioLanguage: null },
        'no release',
      ),
    ).toBeNull()
    expect(await store('hi')).not.toBeNull()
  })

  it('gives a Play now job the Download pick when nothing is watchable', async () => {
    streams.set(ALPHA_URL, [candidate('https-link')])
    const job = await queue(
      { kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID },
      'asap',
    )

    expect((await chooseCandidatesForQueuedJobs(ctx)).ranked).toBe(1)

    const row = await readJob(job.id)
    expect(row.mode).toBe('asap')
    expect(row.candidates!.map((c) => c.streamTitle)).toEqual(['https-link'])
    expect(await eventsOf(job.id)).toEqual([
      {
        kind: 'ranked',
        details: {
          mode: 'REQUEST_MODE_ASAP',
          candidates: [
            {
              candidate: expect.objectContaining({ streamTitle: 'https-link' }),
              verdict: {
                outcome: 'CANDIDATE_OUTCOME_KEPT_BY_FALLBACK',
                rank: 0,
              },
            },
          ],
          fallbackUsed: true,
        },
      },
    ])
  })

  it('ends a job Unavailable when no candidate is acceptable', async () => {
    streams.set(ALPHA_URL, [candidate('cam', { releaseType: 'cam' })])
    const job = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })

    const summary = await chooseCandidatesForQueuedJobs(ctx)

    expect(summary.unavailable).toBe(1)
    const row = await readJob(job.id)
    expect(row.status).toBe('unavailable')
    expect(row.error).toBe(NO_ACCEPTABLE_CANDIDATE_REASON)
    expect(row.candidates).toBeNull()
    expect(row.targetPreset).toBe('4k')
    expect(await eventsOf(job.id)).toEqual([
      {
        kind: 'ranked',
        details: {
          mode: 'REQUEST_MODE_WHEN_READY',
          candidates: [
            {
              candidate: expect.objectContaining({ streamTitle: 'cam' }),
              verdict: {
                outcome: 'CANDIDATE_OUTCOME_DROPPED',
                dropReason: 'CANDIDATE_DROP_REASON_RELEASE_TYPE',
              },
            },
          ],
        },
      },
    ])
  })

  it('ends a job Unavailable when sources cannot look the title up', async () => {
    const job = await queue({ kind: 'movie', tmdbMovieId: UNKNOWN_TMDB_ID })

    await chooseCandidatesForQueuedJobs(ctx)

    const row = await readJob(job.id)
    expect(row.status).toBe('unavailable')
    expect(row.error).toBe(NO_LOOKUP_REASON)
    expect(await eventsOf(job.id)).toEqual([])
  })

  it('leaves a job queued when every source fails or none is enabled', async () => {
    streams.set(ALPHA_URL, new AddonError('timeout', 'slow'))
    streams.set(BETA_URL, new AddonError('unavailable', 'down'))
    const job = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })

    expect((await chooseCandidatesForQueuedJobs(ctx)).waiting).toBe(1)

    // No enabled source is not the job's fault, so it is not counted against it.
    const later = new Date(Date.now() + 60 * 60_000)
    const [alpha, beta] = await database.db.select().from(cinemaSources)
    await setSourceEnabled(ctx.db, alpha!.id, false)
    await setSourceEnabled(ctx.db, beta!.id, false)
    expect(
      (await chooseCandidatesForQueuedJobs(ctx, { now: () => later })).waiting,
    ).toBe(1)

    const row = await readJob(job.id)
    expect(row).toMatchObject({
      status: 'queued',
      candidates: null,
      rankFailures: 1,
    })
    expect(await eventsOf(job.id)).toEqual([])
  })

  it('skips a job whose sources gave no answer until its next try is due', async () => {
    streams.set(ALPHA_URL, new AddonError('timeout', 'slow'))
    streams.set(BETA_URL, new AddonError('unavailable', 'down'))
    const job = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })
    const start = new Date()

    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => start }),
    ).toMatchObject({ waiting: 1, ranked: 0 })
    const failed = await readJob(job.id)
    expect(failed.rankFailures).toBe(1)
    const waitMs = failed.nextRankAt!.getTime() - start.getTime()
    expect(waitMs).toBeGreaterThanOrEqual(48_000)
    expect(waitMs).toBeLessThanOrEqual(72_000)

    // The next pass, 30 seconds on, leaves the job alone.
    streams.set(ALPHA_URL, [candidate('good')])
    streams.set(BETA_URL, [])
    asks = { movie: 0, series: 0 }
    const soon = new Date(start.getTime() + 30_000)
    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => soon }),
    ).toMatchObject({ waiting: 0, ranked: 0 })
    expect(asks.movie).toBe(0)

    // Once the wait runs out the job is ranked and its failure count resets.
    const due = new Date(start.getTime() + 2 * 60_000)
    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => due }),
    ).toMatchObject({ ranked: 1 })
    expect(await readJob(job.id)).toMatchObject({
      rankFailures: 0,
      nextRankAt: null,
    })
  })

  it('doubles the wait after each failed pass', async () => {
    streams.set(ALPHA_URL, new AddonError('timeout', 'slow'))
    streams.delete(BETA_URL)
    const [, beta] = await database.db.select().from(cinemaSources)
    await setSourceEnabled(ctx.db, beta!.id, false)
    const job = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })

    let at = new Date()
    for (const failures of [1, 2, 3]) {
      await chooseCandidatesForQueuedJobs(ctx, { now: () => at })
      const row = await readJob(job.id)
      expect(row.rankFailures).toBe(failures)
      const minutes = (row.nextRankAt!.getTime() - at.getTime()) / 60_000
      expect(minutes).toBeGreaterThanOrEqual(0.8 * 2 ** (failures - 1))
      expect(minutes).toBeLessThanOrEqual(1.2 * 2 ** (failures - 1))
      at = row.nextRankAt!
    }
  })

  it('keeps ranking other jobs while 20 or more keep failing', async () => {
    seriesDown = true
    streams.set(ALPHA_URL, [candidate('good')])
    const failing: DownloadJobRow[] = []
    for (let episode = 1; episode <= 25; episode += 1) {
      failing.push(
        await queue({
          kind: 'episode',
          tmdbSeriesId: SERIES_TMDB_ID,
          seasonNumber: 1,
          episodeNumber: episode,
        }),
      )
    }
    const movie = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })
    const start = new Date()

    // The first pass fills its batch of 20 with failing episodes.
    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => start }),
    ).toMatchObject({ waiting: 20, ranked: 0 })
    expect((await readJob(movie.id)).candidates).toBeNull()

    // Those 20 now wait, so the next pass reaches the movie behind them.
    const next = new Date(start.getTime() + 30_000)
    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => next }),
    ).toMatchObject({ waiting: 5, ranked: 1 })
    expect((await readJob(movie.id)).candidates).toHaveLength(1)
    for (const job of failing) {
      expect((await readJob(job.id)).rankFailures).toBe(1)
    }
  })

  it('leaves a job cancelled while its sources were asked alone', async () => {
    streams.set(ALPHA_URL, [candidate('good')])
    const job = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })
    onAsk = async () => {
      await database.db
        .update(cinemaDownloadJobs)
        .set({ status: 'cancelled' })
        .where(eq(cinemaDownloadJobs.id, job.id))
    }

    const summary = await chooseCandidatesForQueuedJobs(ctx)

    expect(summary.ranked).toBe(0)
    const row = await readJob(job.id)
    expect(row.status).toBe('cancelled')
    expect(row.candidates).toBeNull()
    expect(await eventsOf(job.id)).toEqual([])
  })

  it('returns a job with an expired lease to the queue', async () => {
    streams.set(ALPHA_URL, [candidate('good')])
    const job = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })
    const other = await queue({ kind: 'movie', tmdbMovieId: 604 })
    await chooseCandidatesForQueuedJobs(ctx)
    // The unknown title ended Unavailable; give it candidates and a live lease by hand.
    await database.db
      .update(cinemaDownloadJobs)
      .set({ status: 'queued', candidates: [], error: null })
      .where(eq(cinemaDownloadJobs.id, other.id))

    const now = new Date('2030-01-01T00:00:00Z')
    const expired = await claimNext(new Date(now.getTime() - 1_000))
    const live = await claimNext(new Date(now.getTime() + 60_000))
    expect(expired!.id).toBe(job.id)
    expect(live!.id).toBe(other.id)
    await database.db
      .update(cinemaDownloadJobs)
      .set({ attempts: 1, downloadedBytes: 500n, totalBytes: 1_000n })
      .where(eq(cinemaDownloadJobs.id, job.id))

    const summary = await chooseCandidatesForQueuedJobs(ctx, {
      now: () => now,
    })

    expect(summary.requeued).toBe(1)
    const requeued = await readJob(job.id)
    expect(requeued).toMatchObject({
      status: 'queued',
      leaseToken: null,
      leaseExpiresAt: null,
      attempts: 1,
      downloadedBytes: 0n,
      totalBytes: null,
    })
    expect(requeued.candidates).toHaveLength(1)
    expect((await readJob(other.id)).status).toBe('downloading')
    const requeuedEvents = (await eventsOf(job.id)).filter(
      (e) => e.kind === 'requeued',
    )
    expect(requeuedEvents).toEqual([
      {
        kind: 'requeued',
        details: {
          leaseExpirations: 1,
          maxLeaseExpirations: MAX_LEASE_EXPIRATIONS,
        },
      },
    ])
    expect(
      (await eventsOf(other.id)).filter((e) => e.kind === 'requeued'),
    ).toEqual([])

    const reclaimed = await claimNext(now)
    expect(reclaimed!.id).toBe(job.id)
    expect(reclaimed!.leaseToken).not.toBe(expired!.leaseToken)
  })

  describe('a candidate whose lease keeps expiring', () => {
    const now = new Date('2030-01-01T00:00:00Z')
    const hashA = 'a'.repeat(40)
    const hashB = 'b'.repeat(40)

    function stored(infoHash: string): StoredCandidate {
      return {
        sourceId: '00000000-0000-4000-8000-0000000000aa',
        sourceName: 'Alpha',
        streamTitle: infoHash.slice(0, 4),
        transport: 'bittorrent',
        infoHash,
        fileIndex: 0,
      }
    }

    // A downloading job on its first candidate whose lease ran out, after the given expirations.
    async function expiredJob(
      leaseExpirations: number,
      candidates: StoredCandidate[],
    ): Promise<DownloadJobRow> {
      const job = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })
      await database.db
        .update(cinemaDownloadJobs)
        .set({
          status: 'downloading',
          candidates,
          leaseExpirations,
          leaseToken: '00000000-0000-4000-8000-000000000001',
          leaseExpiresAt: new Date(now.getTime() - 1_000),
        })
        .where(eq(cinemaDownloadJobs.id, job.id))
      return job
    }

    async function failuresOf(infoHash: string): Promise<number> {
      const [row] = await database.db
        .select()
        .from(cinemaReleaseHistory)
        .where(eq(cinemaReleaseHistory.infoHash, infoHash))
      return row?.failureCount ?? 0
    }

    it('counts each expiry and keeps the candidate below the limit', async () => {
      const job = await expiredJob(1, [stored(hashA), stored(hashB)])

      await chooseCandidatesForQueuedJobs(ctx, { now: () => now })

      expect(await readJob(job.id)).toMatchObject({
        status: 'queued',
        attempts: 0,
        leaseExpirations: 2,
      })
      expect(await failuresOf(hashA)).toBe(0)
    })

    it('fails the candidate on the third expiry and moves to the next one', async () => {
      const job = await expiredJob(2, [stored(hashA), stored(hashB)])

      const summary = await chooseCandidatesForQueuedJobs(ctx, {
        now: () => now,
      })

      expect(summary.requeued).toBe(1)
      expect(await readJob(job.id)).toMatchObject({
        status: 'queued',
        attempts: 1,
        leaseExpirations: 0,
        error: LEASE_EXPIRED_ERROR,
        leaseToken: null,
      })
      expect(await failuresOf(hashA)).toBe(1)
      expect(await failuresOf(hashB)).toBe(0)
      const events = (await eventsOf(job.id)).filter((e) =>
        ['requeued', 'attempt_failed', 'attempt_started'].includes(e.kind),
      )
      expect(events).toMatchObject([
        { kind: 'requeued', details: { leaseExpirations: 3 } },
        {
          kind: 'attempt_failed',
          details: { error: LEASE_EXPIRED_ERROR },
        },
        { kind: 'attempt_started', details: { candidateIndex: 1 } },
      ])
      const reclaimed = await claimNext(now)
      expect(reclaimed!.id).toBe(job.id)
    })

    it('ends the job Unavailable when the failed candidate was its last', async () => {
      const job = await expiredJob(2, [stored(hashA)])

      await chooseCandidatesForQueuedJobs(ctx, { now: () => now })

      expect(await readJob(job.id)).toMatchObject({
        status: 'unavailable',
        attempts: 1,
        error: LEASE_EXPIRED_ERROR,
      })
      expect(await failuresOf(hashA)).toBe(1)
      expect((await eventsOf(job.id)).at(-1)).toMatchObject({
        kind: 'unavailable',
        details: { error: LEASE_EXPIRED_ERROR },
      })
    })
  })

  it('stores packScope, releaseType, releaseGroup, and bingeGroup on ranked candidates', async () => {
    streams.set(ALPHA_URL, [
      candidate('season-pack', {
        source: {
          kind: 'torrent',
          infoHash: 'a'.repeat(40),
          fileIndex: 0,
          trackers: ['udp://tracker.example:80'],
        },
        packScope: 'season',
        releaseType: 'web',
        releaseGroup: 'FLUX',
        bingeGroup: 'torrentio|1080p|FLUX',
      }),
    ])
    const job = await queue({
      kind: 'episode',
      tmdbSeriesId: 1396,
      seasonNumber: 1,
      episodeNumber: 1,
    })

    expect((await chooseCandidatesForQueuedJobs(ctx)).ranked).toBe(1)

    const row = await readJob(job.id)
    expect(row.candidates).toEqual([
      expect.objectContaining({
        transport: 'bittorrent',
        infoHash: 'a'.repeat(40),
        packScope: 'season',
        releaseType: 'web',
        releaseGroup: 'FLUX',
        bingeGroup: 'torrentio|1080p|FLUX',
      }),
    ])
  })

  it('picks the info hash that succeeded for episode 1 over a higher-seeder single episode in the same health bucket and keeps fresh fallbacks', async () => {
    const provenHash = '1'.repeat(40)
    const freshHashA = '2'.repeat(40)
    const freshHashB = '3'.repeat(40)
    await recordReleaseSuccess(database.db, {
      target: { kind: 'series', tmdbSeriesId: SERIES_TMDB_ID, seasonNumber: 1 },
      infoHash: provenHash,
      packScope: 'season',
      releaseType: 'web',
      videoCodec: 'h264',
      container: 'mkv',
      releaseGroup: 'FLUX',
    })
    streams.set(ALPHA_URL, [
      torrent('ep2-single-popular', 45, {
        source: {
          kind: 'torrent',
          infoHash: freshHashA,
          fileIndex: 0,
          trackers: [],
        },
        packScope: 'episode',
      }),
      torrent('ep2-proven-pack', 15, {
        source: {
          kind: 'torrent',
          infoHash: provenHash,
          fileIndex: 1,
          trackers: [],
        },
        packScope: 'season',
      }),
      torrent('ep2-single-backup', 40, {
        source: {
          kind: 'torrent',
          infoHash: freshHashB,
          fileIndex: 0,
          trackers: [],
        },
        packScope: 'episode',
      }),
    ])
    const job = await queue({
      kind: 'episode',
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: 1,
      episodeNumber: 2,
    })

    expect((await chooseCandidatesForQueuedJobs(ctx)).ranked).toBe(1)

    const stored = (await readJob(job.id)).candidates!
    expect(stored.map((c) => c.infoHash)).toEqual([
      provenHash,
      freshHashA,
      freshHashB,
    ])
  })

  it('prefers a season 2 pack matching season 1 release group and layout', async () => {
    const matchingPackHash = '4'.repeat(40)
    const otherPackHash = '5'.repeat(40)
    await recordReleaseSuccess(database.db, {
      target: { kind: 'series', tmdbSeriesId: SERIES_TMDB_ID, seasonNumber: 1 },
      infoHash: '1'.repeat(40),
      packScope: 'season',
      releaseType: 'web',
      videoCodec: 'h264',
      container: 'mkv',
      releaseGroup: 'FLUX',
    })
    streams.set(ALPHA_URL, [
      torrent('s2-other-pack', 45, {
        source: {
          kind: 'torrent',
          infoHash: otherPackHash,
          fileIndex: 0,
          trackers: [],
        },
        packScope: 'season',
        releaseGroup: 'OTHER',
        releaseType: 'web',
        videoCodec: 'h264',
        container: 'mkv',
      }),
      torrent('s2-flux-pack', 20, {
        source: {
          kind: 'torrent',
          infoHash: matchingPackHash,
          fileIndex: 0,
          trackers: [],
        },
        packScope: 'season',
        releaseGroup: 'FLUX',
        releaseType: 'web',
        videoCodec: 'h264',
        container: 'mkv',
      }),
    ])
    const job = await queue({
      kind: 'episode',
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: 2,
      episodeNumber: 1,
    })

    expect((await chooseCandidatesForQueuedJobs(ctx)).ranked).toBe(1)

    const stored = (await readJob(job.id)).candidates!
    expect(stored.map((c) => c.infoHash)).toEqual([
      matchingPackHash,
      otherPackHash,
    ])
  })

  it('ranks a remembered movie hash first and demotes a failed hash behind untried candidates', async () => {
    const goodHash = 'a'.repeat(40)
    const badHash = 'b'.repeat(40)
    const freshHash = 'c'.repeat(40)
    await recordReleaseSuccess(database.db, {
      target: { kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID },
      infoHash: goodHash,
    })
    await recordReleaseFailure(database.db, {
      target: { kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID },
      infoHash: badHash,
    })
    streams.set(ALPHA_URL, [
      torrent('bad-movie', 900, {
        source: {
          kind: 'torrent',
          infoHash: badHash,
          fileIndex: 0,
          trackers: [],
        },
      }),
      torrent('fresh-movie', 40, {
        source: {
          kind: 'torrent',
          infoHash: freshHash,
          fileIndex: 0,
          trackers: [],
        },
      }),
      torrent('good-movie', 10, {
        source: {
          kind: 'torrent',
          infoHash: goodHash,
          fileIndex: 0,
          trackers: [],
        },
      }),
    ])
    const job = await queue({ kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID })

    expect((await chooseCandidatesForQueuedJobs(ctx)).ranked).toBe(1)

    const stored = (await readJob(job.id)).candidates!
    expect(stored.map((c) => c.infoHash)).toEqual([
      goodHash,
      freshHash,
      badHash,
    ])
  })
})

describe('an episode job queued before its release', () => {
  const DAY_MS = 24 * 60 * 60 * 1000

  // An ISO date (YYYY-MM-DD) the given number of days from now.
  function airDateIn(days: number): string {
    return new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10)
  }

  // TMDB lists episodes 1 and 2 only.
  async function queueUnaired(
    airDate: string,
    episodeNumber = 1,
  ): Promise<DownloadJobRow> {
    episodeAirDate = airDate
    const row = await createDownloadJobIfNoneActive(database.db, {
      target: {
        kind: 'episode',
        tmdbSeriesId: SERIES_TMDB_ID,
        seasonNumber: 1,
        episodeNumber,
      },
      displayTitle: 'Title',
      priority: 'high',
      mode: 'when_ready',
      releaseAt: releaseTimeForAirDate(airDate),
    })
    return row!
  }

  beforeEach(() => {
    streams.set(ALPHA_URL, [candidate('good')])
  })

  it('asks no source before its release time, then is ranked', async () => {
    const job = await queueUnaired(airDateIn(3))
    const release = job.releaseAt!

    for (const at of [new Date(), new Date(release.getTime() - 60_000)]) {
      expect(
        await chooseCandidatesForQueuedJobs(ctx, { now: () => at }),
      ).toMatchObject({ ranked: 0, waiting: 0, unavailable: 0 })
    }
    expect(asks.series).toBe(0)

    const due = new Date(release.getTime() + 60_000)
    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => due }),
    ).toMatchObject({ ranked: 1 })
    expect((await readJob(job.id)).releaseAt).toEqual(release)
  })

  it('waits a week longer when TMDB moves the air date a week later', async () => {
    const job = await queueUnaired(airDateIn(3))
    episodeAirDate = airDateIn(10)
    const moved = releaseTimeForAirDate(episodeAirDate)!

    const due = new Date(job.releaseAt!.getTime() + 60_000)
    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => due }),
    ).toMatchObject({ ranked: 0, waiting: 1 })
    expect(asks.series).toBe(0)
    expect(await readJob(job.id)).toMatchObject({
      status: 'queued',
      candidates: null,
      releaseAt: moved,
      nextRankAt: moved,
    })

    const stillWaiting = new Date(moved.getTime() - 60_000)
    await chooseCandidatesForQueuedJobs(ctx, { now: () => stillWaiting })
    expect(asks.series).toBe(0)

    const movedDue = new Date(moved.getTime() + 60_000)
    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => movedDue }),
    ).toMatchObject({ ranked: 1 })
  })

  it('checks again a day later when TMDB drops the air date', async () => {
    const job = await queueUnaired(airDateIn(3))
    episodeAirDate = null

    const due = new Date(job.releaseAt!.getTime() + 60_000)
    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => due }),
    ).toMatchObject({ ranked: 0, waiting: 1, unavailable: 0 })
    expect(asks.series).toBe(0)
    expect(await readJob(job.id)).toMatchObject({
      status: 'queued',
      releaseAt: job.releaseAt,
      nextRankAt: new Date(due.getTime() + DAY_MS),
      rankFailures: 0,
    })

    episodeAirDate = airDateIn(3)
    const nextDay = new Date(due.getTime() + DAY_MS)
    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => nextDay }),
    ).toMatchObject({ ranked: 1 })
  })

  it('ends Unavailable when TMDB no longer lists the episode', async () => {
    const job = await queueUnaired(airDateIn(3), 5)
    const due = new Date(job.releaseAt!.getTime() + 60_000)
    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => due }),
    ).toMatchObject({ unavailable: 1 })
    expect(asks.series).toBe(0)
    expect(await readJob(job.id)).toMatchObject({
      status: 'unavailable',
      error: EPISODE_GONE_REASON,
    })
  })

  it('is left alone when ranked directly before its release', async () => {
    const job = await queueUnaired(airDateIn(3))
    expect(await chooseCandidatesForJob(ctx, job)).toBe('unchanged')
    expect(asks.series).toBe(0)
  })
})

describe("a fresh episode's Download job", () => {
  const HOUR_MS = 60 * 60 * 1000
  const DAY_MS = 24 * HOUR_MS
  const sd = candidate('720', { resolution: '720p' })
  const hd = candidate('1080')

  // An episode job queued after its release time, which was the given time ago.
  async function queueFresh(
    releasedAgoMs: number,
    mode: DownloadJobRow['mode'] = 'when_ready',
  ): Promise<DownloadJobRow> {
    const row = await createDownloadJobIfNoneActive(database.db, {
      target: {
        kind: 'episode',
        tmdbSeriesId: SERIES_TMDB_ID,
        seasonNumber: 1,
        episodeNumber: 1,
      },
      displayTitle: 'Title',
      priority: 'high',
      mode,
      releaseAt: new Date(Date.now() - releasedAgoMs),
    })
    return row!
  }

  async function setJob(
    id: string,
    changes: Partial<typeof cinemaDownloadJobs.$inferInsert>,
  ): Promise<void> {
    await database.db
      .update(cinemaDownloadJobs)
      .set(changes)
      .where(eq(cinemaDownloadJobs.id, id))
  }

  it('holds out for 1080p, then takes the 720p copy 13 hours on', async () => {
    streams.set(ALPHA_URL, [sd])
    const job = await queueFresh(HOUR_MS)
    const first = new Date()

    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => first }),
    ).toMatchObject({ waiting: 1, ranked: 0, unavailable: 0 })
    expect(await readJob(job.id)).toMatchObject({
      status: 'queued',
      candidates: null,
      error: null,
      firstOfferedAt: first,
      rankFailures: 1,
    })
    expect((await eventsOf(job.id)).map((e) => e.kind)).toEqual(['ranked'])

    const later = new Date(first.getTime() + 13 * HOUR_MS)
    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => later }),
    ).toMatchObject({ ranked: 1 })
    expect(await readJob(job.id)).toMatchObject({
      candidates: [expect.objectContaining({ streamTitle: '720' })],
      firstOfferedAt: first,
      rankFailures: 0,
      nextRankAt: null,
    })
    expect((await eventsOf(job.id)).map((e) => e.kind)).toEqual([
      'ranked',
      'ranked',
    ])
  })

  it('stores only the 1080p copy while it holds out', async () => {
    streams.set(ALPHA_URL, [sd, hd])
    const job = await queueFresh(HOUR_MS)

    expect(await chooseCandidatesForQueuedJobs(ctx)).toMatchObject({
      ranked: 1,
    })
    expect((await readJob(job.id)).candidates).toEqual([
      expect.objectContaining({ streamTitle: '1080' }),
    ])
  })

  it('finds a 1080p copy ranked below the copies it would store', async () => {
    await updateQualitySettings(ctx.db, {
      whenReadyPreset: '720p',
      upgradePreset: '4k',
    })
    streams.set(ALPHA_URL, [
      candidate('720-a', { resolution: '720p' }),
      candidate('720-b', { resolution: '720p' }),
      candidate('720-c', { resolution: '720p' }),
      hd,
    ])
    const job = await queueFresh(HOUR_MS)

    expect(await chooseCandidatesForQueuedJobs(ctx)).toMatchObject({
      ranked: 1,
    })
    expect((await readJob(job.id)).candidates).toEqual([
      expect.objectContaining({ streamTitle: '1080' }),
    ])
  })

  it('holds out against a 1080p copy too small for the runtime', async () => {
    // About 0.37 GiB per hour of the 45-minute episode, below the 1080p band.
    streams.set(ALPHA_URL, [candidate('thin', { sizeBytes: 300_000_000 })])
    const job = await queueFresh(HOUR_MS)

    expect(await chooseCandidatesForQueuedJobs(ctx)).toMatchObject({
      waiting: 1,
      ranked: 0,
    })
    expect((await readJob(job.id)).candidates).toBeNull()
  })

  it('counts the hold from the first offer, not the release', async () => {
    const job = await queueFresh(20 * HOUR_MS)
    const start = new Date()

    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => start }),
    ).toMatchObject({ waiting: 1, unavailable: 0 })
    expect(await readJob(job.id)).toMatchObject({
      status: 'queued',
      firstOfferedAt: null,
      lastCheckedAt: start,
    })
    expect(await eventsOf(job.id)).toEqual([
      { kind: 'ranked', details: { mode: 'REQUEST_MODE_WHEN_READY' } },
    ])

    streams.set(ALPHA_URL, [sd])
    const offered = new Date(start.getTime() + HOUR_MS)
    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => offered }),
    ).toMatchObject({ waiting: 1, ranked: 0 })
    expect((await readJob(job.id)).firstOfferedAt).toEqual(offered)
  })

  it('does not start the hold for an offer of another title', async () => {
    streams.set(ALPHA_URL, [candidate('other', { titleMatch: false })])
    const job = await queueFresh(HOUR_MS)

    expect(await chooseCandidatesForQueuedJobs(ctx)).toMatchObject({
      waiting: 1,
    })
    expect((await readJob(job.id)).firstOfferedAt).toBeNull()
  })

  it('tries again no later than the end of the hold', async () => {
    streams.set(ALPHA_URL, [sd])
    const job = await queueFresh(HOUR_MS)
    const now = new Date()
    const firstOfferedAt = new Date(now.getTime() - 12 * HOUR_MS + 60_000)
    await setJob(job.id, { firstOfferedAt, rankFailures: 5 })

    await chooseCandidatesForQueuedJobs(ctx, { now: () => now })

    expect(await readJob(job.id)).toMatchObject({
      candidates: null,
      nextRankAt: new Date(firstOfferedAt.getTime() + 12 * HOUR_MS),
    })
  })

  it('waits at most 30 minutes until the day after the air date, then doubles on', async () => {
    streams.set(ALPHA_URL, new AddonError('timeout', 'slow'))
    streams.set(BETA_URL, new AddonError('unavailable', 'down'))
    const job = await queueFresh(HOUR_MS)
    await setJob(job.id, { rankFailures: 6 })
    const now = new Date()

    await chooseCandidatesForQueuedJobs(ctx, { now: () => now })
    const steady = await readJob(job.id)
    expect(steady.rankFailures).toBe(6)
    const steadyMinutes =
      (steady.nextRankAt!.getTime() - now.getTime()) / 60_000
    expect(steadyMinutes).toBeGreaterThanOrEqual(0.8 * 32)
    expect(steadyMinutes).toBeLessThanOrEqual(30)

    // A release time 4 days ago means the day after the air date ended yesterday.
    await setJob(job.id, {
      releaseAt: new Date(now.getTime() - 4 * DAY_MS),
      nextRankAt: null,
    })
    await chooseCandidatesForQueuedJobs(ctx, { now: () => now })
    const doubling = await readJob(job.id)
    expect(doubling.rankFailures).toBe(7)
    const minutes = (doubling.nextRankAt!.getTime() - now.getTime()) / 60_000
    expect(minutes).toBeGreaterThanOrEqual(0.8 * 64)
    expect(minutes).toBeLessThanOrEqual(1.2 * 64)
  })

  it('skips a release that already failed and waits for a new one', async () => {
    const dead = torrent('dead', 50)
    await recordReleaseFailure(database.db, {
      target: { kind: 'series', tmdbSeriesId: SERIES_TMDB_ID, seasonNumber: 1 },
      infoHash: 'dead'.padEnd(40, '0'),
    })
    streams.set(ALPHA_URL, [dead])
    const job = await queueFresh(HOUR_MS)
    const start = new Date()

    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => start }),
    ).toMatchObject({ waiting: 1, ranked: 0 })
    expect((await readJob(job.id)).candidates).toBeNull()

    streams.set(ALPHA_URL, [dead, torrent('fresh', 10)])
    const later = new Date(start.getTime() + HOUR_MS)
    expect(
      await chooseCandidatesForQueuedJobs(ctx, { now: () => later }),
    ).toMatchObject({ ranked: 1 })
    expect(
      (await readJob(job.id)).candidates!.map((c) => c.streamTitle),
    ).toEqual(['fresh'])
  })

  it('ends Unavailable 15 days after its release with no offers', async () => {
    const job = await queueFresh(15 * DAY_MS)

    expect(await chooseCandidatesForQueuedJobs(ctx)).toMatchObject({
      unavailable: 1,
    })
    expect(await readJob(job.id)).toMatchObject({
      status: 'unavailable',
      error: NO_ACCEPTABLE_CANDIDATE_REASON,
    })
  })

  it('leaves a Play now job as it was', async () => {
    streams.set(ALPHA_URL, [candidate('cam', { releaseType: 'cam' })])
    const job = await queueFresh(HOUR_MS, 'asap')

    expect(await chooseCandidatesForQueuedJobs(ctx)).toMatchObject({
      unavailable: 1,
    })
    expect((await readJob(job.id)).status).toBe('unavailable')
  })
})

describe('cinema-sources-jobs module', () => {
  it('registers the worker like the other cinema workers', async () => {
    const modules = await loadModules()
    expect(modules.map((m) => m.name)).toContain('cinema-sources-jobs')
    expect(workerDefinitions(modules).map((w) => w.id)).toContain(
      CINEMA_SOURCES_JOBS_WORKER_ID,
    )
  })
})
