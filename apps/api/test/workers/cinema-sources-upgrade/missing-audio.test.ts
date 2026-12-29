import { createAudioTracks } from '#/data/cinema/audio/create-audio-tracks.js'
import {
  recordReleaseFailure,
  recordReleaseMissingAudio,
} from '#/data/cinema/release-history/upsert-release-history.js'
import { createSource } from '#/data/cinema/source/create-source.js'
import { cinemaMediaFiles, cinemaSeries } from '#/db/schemas/cinema.js'
import { cinemaReleaseHistory } from '#/db/schemas/cinema/release-history.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { cinemaTitleAudio } from '#/db/schemas/cinema/title-audio.js'
import type { AddonCandidate, AddonClient } from '#/lib/addons/index.js'
import {
  appDataHooks,
  loadModules,
  type ModuleContext,
} from '#/server/modules.js'
import {
  MISSING_AUDIO_ACTIVE_CAP,
  upgradeLowCopies,
} from '#/workers/cinema-sources-upgrade/index.js'
import { cinemaSeed } from '#test/support/cinema.js'
import { createTestContext } from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { fakeTmdbClient } from '#test/support/tmdb.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const NOW = new Date('2026-06-01T12:00:00Z')
const DAY_MS = 24 * 60 * 60 * 1000
const SHOW_TMDB_ID = 209867
const GIB = 1024 ** 3

let database: TestDatabase
let ctx: ModuleContext
let offered: AddonCandidate[]
let originalLanguage: string
let seriesId: string
let nextEpisode: number

const seed = cinemaSeed(() => ctx)

function ago(days: number): Date {
  return new Date(NOW.getTime() - days * DAY_MS)
}

/** A 1080p season pack whose info hash repeats one hex digit. */
function release(
  hexChar: string,
  overrides: Partial<AddonCandidate> = {},
): AddonCandidate {
  return {
    source: {
      kind: 'torrent',
      infoHash: hexChar.repeat(40),
      fileIndex: null,
      trackers: [],
    },
    label: `release-${hexChar}`,
    filename: null,
    resolution: '1080p',
    releaseType: 'web',
    upscaled: false,
    is3d: false,
    languages: [],
    multiAudio: false,
    titleMatch: true,
    videoCodec: 'h264',
    audioCodec: null,
    container: null,
    hdr: null,
    sizeBytes: 1.5 * GIB,
    sizeScope: 'file',
    seeders: 50,
    packScope: null,
    releaseGroup: null,
    bingeGroup: null,
    ...overrides,
  }
}

const dualAudio = (hexChar: string, overrides: Partial<AddonCandidate> = {}) =>
  release(hexChar, { multiAudio: true, ...overrides })

/** Stores the show's next episode, a 1080p download with one track per language. */
async function addEpisode(
  languages: (string | null)[],
  options: {
    addedDaysAgo?: number
    checkedAt?: Date
    preset?: '720p' | '1080p' | '4k'
  } = {},
): Promise<number> {
  const episodeNumber = nextEpisode++
  const episode = await seed.insertEpisode(seriesId, {
    seasonNumber: 1,
    episodeNumber,
  })
  const [file] = await ctx.db
    .insert(cinemaMediaFiles)
    .values({
      objectId: await seed.claimObject(),
      filename: 'video.mp4',
      container: 'mp4',
      episodeId: episode.id,
      addedAt: ago(options.addedDaysAgo ?? 1),
      upgradeCheckedAt: options.checkedAt ?? null,
      height: 1080,
      videoCodec: 'h264',
      durationMs: BigInt(45 * 60 * 1000),
      matchedPreset: options.preset ?? '1080p',
    })
    .returning()
  await createAudioTracks(
    ctx.db,
    file!.id,
    languages.map((language, streamIndex) => ({ streamIndex, language })),
  )
  await ctx.db.insert(cinemaDownloadJobs).values({
    tmdbSeriesId: SHOW_TMDB_ID,
    seasonNumber: 1,
    episodeNumber,
    displayTitle: 'Show',
    priority: 'medium',
    status: 'ready',
    mediaFileId: file!.id,
  })
  return episodeNumber
}

async function setAudio(language: string, setAt: Date): Promise<void> {
  await ctx.db
    .insert(cinemaTitleAudio)
    .values({ kind: 'series', tmdbId: SHOW_TMDB_ID, language, setAt })
}

async function queuedJobs() {
  return ctx.db
    .select()
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.status, 'queued'))
    .orderBy(cinemaDownloadJobs.episodeNumber)
}

async function queuedReleases(): Promise<string[][]> {
  const jobs = await queuedJobs()
  return jobs.map((job) => job.candidates!.map((c) => c.streamTitle))
}

const sweep = (now = NOW, batchSize?: number) =>
  upgradeLowCopies(ctx, {
    now: () => now,
    batchSize,
    onError: (err) => {
      throw err
    },
  })

const season = {
  kind: 'series' as const,
  tmdbSeriesId: SHOW_TMDB_ID,
  seasonNumber: 1,
}

beforeAll(async () => {
  database = await createTestDatabase()
  const addons: AddonClient = {
    async getManifest() {
      throw new Error('not used')
    },
    async getStreams() {
      return offered
    },
    async getSeriesEpisodes() {
      return []
    },
  }
  ctx = createTestContext(database, {
    addons,
    tmdb: fakeTmdbClient({
      getSeriesImdbId: async () => 'tt0000001',
      getSeries: async (tmdbId) => ({
        tmdbId,
        title: 'Frieren',
        overview: '',
        firstAirYear: 2023,
        status: null,
        nextEpisodeToAir: null,
        posterPath: null,
        backdropPath: null,
        originalLanguage,
        seasons: [],
      }),
      getSeriesOriginalLanguage: async () => originalLanguage,
    }),
    apps: appDataHooks(await loadModules()),
  })
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  offered = []
  originalLanguage = 'ja'
  nextEpisode = 1
  await ctx.db.delete(cinemaReleaseHistory)
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaTitleAudio)
  await createSource(ctx.db, {
    manifestUrl: `https://alpha.example/${Math.random()}/manifest.json`,
    name: 'Alpha',
  })
  const series = await seed.insertSeries({
    tmdbId: SHOW_TMDB_ID,
    originalLanguage: 'ja',
  })
  seriesId = series.id
})

describe('upgradeLowCopies for a missing language', () => {
  it('replaces a Japanese-only episode once a Dual Audio release appears', async () => {
    await addEpisode(['ja'])
    offered = [release('a', { languages: ['ja'] })]
    expect(await sweep()).toMatchObject({ checked: 1, queuedAudio: 0 })
    expect(await queuedJobs()).toEqual([])

    offered = [release('a', { languages: ['ja'] }), dualAudio('b')]
    expect(await sweep(ago(-2))).toMatchObject({ checked: 1, queuedAudio: 1 })

    const [job] = await queuedJobs()
    expect(job).toMatchObject({
      kind: 'redownload',
      redownloadReason: 'missing_audio',
      priority: 'low',
      mode: 'when_ready',
      whenAudioMissing: 'stop',
      originalLanguage: 'ja',
      audioCheck: true,
    })
    expect(job!.candidates!.map((c) => c.streamTitle)).toEqual(['release-b'])
  })

  it('takes a 1080p release over a stored 4K one, but nothing lower', async () => {
    await addEpisode(['ja'], { preset: '4k' })
    offered = [
      dualAudio('a', { resolution: '720p', sizeBytes: 0.7 * GIB }),
      dualAudio('b'),
    ]
    await sweep()
    expect(await queuedReleases()).toEqual([['release-b']])
  })

  it('takes a release small for 1080p only after the full-size ones', async () => {
    // 1.2 GiB per hour of the stored episode, under the full size of a 1080p encode.
    const small = dualAudio('a', { sizeBytes: 0.9 * GIB, seeders: 900 })
    await addEpisode(['ja'])
    offered = [small]
    await sweep()
    expect(await queuedReleases()).toEqual([['release-a']])

    await addEpisode(['ja'])
    offered = [small, dualAudio('b')]
    await sweep()
    expect(await queuedReleases()).toEqual([
      ['release-a'],
      ['release-b', 'release-a'],
    ])
  })

  it('replaces episodes after a change to Hindi, and keeps one with no Hindi release', async () => {
    await addEpisode(['ja', 'en'], { addedDaysAgo: 200 })
    await setAudio('hi', ago(1))

    // Dual Audio says nothing of a Hindi dub of a Japanese show.
    offered = [dualAudio('a')]
    await sweep()
    expect(await queuedJobs()).toEqual([])

    offered = [dualAudio('a'), release('b', { languages: ['hi'] })]
    await sweep(ago(-2))
    expect(await queuedReleases()).toEqual([['release-b']])
    expect((await queuedJobs())[0]).toMatchObject({
      audioLanguage: 'hi',
      requestedAudioLanguage: 'hi',
      whenAudioMissing: 'stop',
    })
  })

  it('looks for English on an English show stored only as a dub', async () => {
    originalLanguage = 'en'
    await ctx.db.update(cinemaSeries).set({ originalLanguage: 'en' })
    await addEpisode(['hi'])
    offered = [release('a'), release('b', { languages: ['en'] })]
    await sweep()
    expect(await queuedReleases()).toEqual([['release-b']])
  })

  it.each([
    ['has an untagged track', ['ja', null], {}],
    ['has both languages', ['ja', 'en'], {}],
    ['was added more than 90 days ago', ['ja'], { addedDaysAgo: 91 }],
  ])('leaves alone a copy that %s', async (_case, languages, options) => {
    // Stored in 4K, so there is no better quality to search for either.
    await addEpisode(languages, { preset: '4k', ...options })
    offered = [dualAudio('a')]
    expect(await sweep()).toMatchObject({ checked: 0, queuedAudio: 0 })
    expect(await queuedJobs()).toEqual([])
  })

  it('skips releases known to lack the language, bad releases, dead torrents, and direct links', async () => {
    await addEpisode(['ja'])
    await recordReleaseMissingAudio(ctx.db, {
      target: season,
      infoHash: 'a'.repeat(40),
      languages: ['en'],
    })
    await recordReleaseFailure(ctx.db, {
      target: season,
      infoHash: 'b'.repeat(40),
    })
    offered = [
      dualAudio('a'),
      dualAudio('b'),
      dualAudio('c', { seeders: 0 }),
      dualAudio('d', {
        source: { kind: 'url', url: 'https://cdn.example/d.mkv' },
      }),
    ]
    expect(await sweep()).toMatchObject({ checked: 1, queuedAudio: 0 })
    expect(await queuedJobs()).toEqual([])
  })

  it('still upgrades the quality when no release has the language', async () => {
    await addEpisode(['ja'])
    offered = [
      release('a', {
        languages: ['ja'],
        resolution: '2160p',
        sizeBytes: 8 * GIB,
      }),
    ]
    expect(await sweep()).toMatchObject({ queued: 1, queuedAudio: 0 })
    expect((await queuedJobs())[0]).toMatchObject({
      kind: 'upgrade',
      redownloadReason: null,
    })
  })

  it('does not fetch a 4K release known to lack a language the stored copy has', async () => {
    await addEpisode(['ja', 'en'])
    await recordReleaseMissingAudio(ctx.db, {
      target: season,
      infoHash: 'a'.repeat(40),
      languages: ['en'],
    })
    const in4k = { resolution: '2160p' as const, sizeBytes: 8 * GIB }
    offered = [release('a', in4k), release('b', in4k)]
    await sweep()
    expect(await queuedReleases()).toEqual([['release-b']])
  })

  it('searches copies affected by a changed setting first, though checked today', async () => {
    const checkedAt = new Date(NOW.getTime() - 60 * 60 * 1000)
    // Added after the setting, so only lacking a language, and never checked.
    const later = await addEpisode(['ja'], { addedDaysAgo: 0 })
    const affected = await addEpisode(['ja'], { addedDaysAgo: 100, checkedAt })
    await setAudio('hi', new Date(NOW.getTime() - 30 * 60 * 1000))
    offered = [release('a', { languages: ['hi'] })]

    await sweep(NOW, 1)
    expect((await queuedJobs()).map((j) => j.episodeNumber)).toEqual([affected])
    await sweep(NOW, 1)
    expect((await queuedJobs()).map((j) => j.episodeNumber)).toEqual([
      later,
      affected,
    ])
  })

  it('keeps a few such jobs active, and leaves the rest unchecked for later', async () => {
    const total = MISSING_AUDIO_ACTIVE_CAP + 2
    for (let i = 0; i < total; i++) {
      await addEpisode(['ja'])
    }
    offered = [dualAudio('a')]
    expect(await sweep()).toMatchObject({
      queuedAudio: MISSING_AUDIO_ACTIVE_CAP,
    })
    expect(await sweep()).toMatchObject({ checked: 0, queuedAudio: 0 })

    // The files were added at the same time, so which ones were queued varies.
    const [job] = await queuedJobs()
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'unavailable' })
      .where(eq(cinemaDownloadJobs.id, job!.id))
    expect(await sweep()).toMatchObject({ queuedAudio: 1 })
  })
})
