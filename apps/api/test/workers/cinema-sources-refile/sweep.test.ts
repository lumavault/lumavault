import { randomUUID } from 'node:crypto'
import { moveMediaFilesToEpisodes } from '#/data/cinema/media-file/update-media-file.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaSeries,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import type { StorageGateway } from '#/lib/storage-gateway.js'
import {
  appDataHooks,
  loadModules,
  workerDefinitions,
  type ModuleContext,
} from '#/server/modules.js'
import { SYSTEM_ACTOR } from '#/services/audit/index.js'
import {
  CINEMA_SOURCES_REFILE_WORKER_ID,
  formatRefileSummary,
  refileMisnamedEpisodes,
} from '#/workers/cinema-sources-refile/index.js'
import { createTestContext } from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const TITLES = [
  'Pilot',
  'The Bicycle Thief',
  'Come Fly with Me',
  'The Incident',
  'Coal Digger',
  'Run for Your Wife',
]

let database: TestDatabase
let ctx: ModuleContext
let deletedObjects: string[]
let nextTmdbId = 1

interface Show {
  tmdbId: number
  /** Episode IDs by episode number. */
  episodes: Map<number, string>
}

/** Stores a show with one season of six episodes and no files. */
async function addShow(): Promise<Show> {
  const tmdbId = nextTmdbId++
  const [series] = await ctx.db
    .insert(cinemaSeries)
    .values({ tmdbId, title: 'Show' })
    .returning()
  const episodes = new Map<number, string>()
  for (const [i, title] of TITLES.entries()) {
    const [episode] = await ctx.db
      .insert(cinemaEpisodes)
      .values({
        seriesId: series!.id,
        tmdbId: nextTmdbId++,
        seasonNumber: 1,
        episodeNumber: i + 1,
        title,
      })
      .returning()
    episodes.set(i + 1, episode!.id)
  }
  return { tmdbId, episodes }
}

/** Stores a file on an episode, made by a finished download job unless jobless. */
async function addFile(
  show: Show,
  episodeNumber: number,
  filename: string,
  options: { jobless?: boolean } = {},
): Promise<string> {
  const objectId = `obj-${randomUUID()}`
  await ctx.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes: 1000n })
  const [file] = await ctx.db
    .insert(cinemaMediaFiles)
    .values({ filename, episodeId: show.episodes.get(episodeNumber)! })
    .returning()
  await ctx.db
    .insert(cinemaVideoVariants)
    .values({ mediaFileId: file!.id, objectId })
  if (!options.jobless) {
    await ctx.db.insert(cinemaDownloadJobs).values({
      tmdbSeriesId: show.tmdbId,
      seasonNumber: 1,
      episodeNumber,
      displayTitle: 'Show',
      priority: 'medium',
      status: 'ready',
      mediaFileId: file!.id,
    })
  }
  return file!.id
}

/** The episode number a file is on, or null when the file is gone. */
async function episodeOf(show: Show, fileId: string): Promise<number | null> {
  const [row] = await ctx.db
    .select()
    .from(cinemaMediaFiles)
    .where(eq(cinemaMediaFiles.id, fileId))
  const found = [...show.episodes].find(([, id]) => id === row?.episodeId)
  return found ? found[0] : null
}

beforeAll(async () => {
  database = await createTestDatabase()
  const gateway = {
    async delete(objectId: string) {
      deletedObjects.push(objectId)
    },
  } as unknown as StorageGateway
  ctx = createTestContext(database, {
    gateway,
    apps: appDataHooks(await loadModules()),
  })
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  deletedObjects = []
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaVideoVariants)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(iamObjectClaims)
})

describe('refileMisnamedEpisodes', () => {
  it('moves misfiled files, deletes a second copy and keeps the rest', async () => {
    const show = await addShow()
    const pilot = await addFile(show, 1, 'Show.S01E01.1080p.WEB-DL.mp4')
    const wife = await addFile(show, 2, 'show.s01e02.Run for Your Wife.mp4')
    const thief = await addFile(show, 3, 'show.s01e03.The Bicycle Thief.mp4')
    const webIncident = await addFile(show, 4, 'Show.S01E04.1080p.WEB-DL.mp4')
    const incident = await addFile(show, 5, 'show.s01e05.The Incident.mp4')
    const digger = await addFile(show, 6, 'show.s01e06.Coal Digger.mp4')

    const summary = await refileMisnamedEpisodes(ctx, SYSTEM_ACTOR)

    expect(summary).toEqual({
      moved: ['Show S01E02 to E06', 'Show S01E03 to E02', 'Show S01E06 to E05'],
      deleted: ['Show S01E05 (show.s01e05.The Incident.mp4)'],
      skipped: [],
    })
    expect(await episodeOf(show, pilot)).toBe(1)
    expect(await episodeOf(show, thief)).toBe(2)
    expect(await episodeOf(show, webIncident)).toBe(4)
    expect(await episodeOf(show, digger)).toBe(5)
    expect(await episodeOf(show, wife)).toBe(6)
    expect(await episodeOf(show, incident)).toBeNull()
    expect(deletedObjects).toHaveLength(1)

    // A second run finds every file where its name puts it.
    expect(await refileMisnamedEpisodes(ctx, SYSTEM_ACTOR)).toEqual({
      moved: [],
      deleted: [],
      skipped: [],
    })
  })

  it('moves a file onto an episode that has none and deletes nothing', async () => {
    const show = await addShow()
    const thief = await addFile(show, 3, 'show.s01e03.The Bicycle Thief.mp4')

    const summary = await refileMisnamedEpisodes(ctx, SYSTEM_ACTOR)

    expect(summary).toEqual({
      moved: ['Show S01E03 to E02'],
      deleted: [],
      skipped: [],
    })
    expect(await episodeOf(show, thief)).toBe(2)
    expect(deletedObjects).toEqual([])
  })

  it('deletes nothing when the file a second copy doubles has gone', async () => {
    const show = await addShow()
    const kept = await addFile(show, 4, 'Show.S01E04.1080p.WEB-DL.mp4')
    const incident = await addFile(show, 5, 'show.s01e05.The Incident.mp4')
    await ctx.db.delete(cinemaVideoVariants)
    await ctx.db.delete(cinemaMediaFiles).where(eq(cinemaMediaFiles.id, kept))

    // A plan read before the kept file went must stop at its check.
    const moved = await ctx.db.transaction((tx) =>
      moveMediaFilesToEpisodes(tx, [
        {
          mediaFileId: incident,
          fromEpisodeId: show.episodes.get(5)!,
          toEpisodeId: null,
        },
        {
          mediaFileId: kept,
          fromEpisodeId: show.episodes.get(4)!,
          toEpisodeId: show.episodes.get(4)!,
        },
      ]),
    )

    expect(moved).toBe(false)
    expect(await episodeOf(show, incident)).toBe(5)
  })

  it('leaves a hand upload where it was matched', async () => {
    const show = await addShow()
    const upload = await addFile(show, 2, 'show.s01e02.Coal Digger.mp4', {
      jobless: true,
    })

    const summary = await refileMisnamedEpisodes(ctx, SYSTEM_ACTOR)

    expect(summary.moved).toEqual([])
    expect(await episodeOf(show, upload)).toBe(2)
  })

  it('skips a season with a download in progress', async () => {
    const show = await addShow()
    const thief = await addFile(show, 3, 'show.s01e03.The Bicycle Thief.mp4')
    await ctx.db.insert(cinemaDownloadJobs).values({
      tmdbSeriesId: show.tmdbId,
      seasonNumber: 1,
      episodeNumber: 6,
      displayTitle: 'Show',
      priority: 'medium',
      status: 'queued',
    })

    const summary = await refileMisnamedEpisodes(ctx, SYSTEM_ACTOR)

    expect(summary).toEqual({
      moved: [],
      deleted: [],
      skipped: ['Show season 1: a download is in progress'],
    })
    expect(await episodeOf(show, thief)).toBe(3)
  })
})

describe('cinema-sources-refile worker', () => {
  it('is registered for the Workers page and sums up a run', async () => {
    const ids = workerDefinitions(await loadModules()).map((w) => w.id)
    expect(ids).toContain(CINEMA_SOURCES_REFILE_WORKER_ID)
    expect(
      formatRefileSummary({
        moved: ['Show S01E03 to E02'],
        deleted: [],
        skipped: ['Show season 2: a download is in progress'],
      }),
    ).toBe(
      'Moved 1, deleted 0, skipped 1. Moved Show S01E03 to E02. Skipped Show season 2: a download is in progress',
    )
  })
})
