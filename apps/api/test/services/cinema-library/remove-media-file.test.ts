import { randomUUID } from 'node:crypto'
import { fromJson, type JsonValue } from '@bufbuild/protobuf'
import { DOWNLOAD_JOB_EVENT_SCHEMAS } from '#/data/cinema/download-job-event/constants.js'
import { getDownloadJobEvents } from '#/data/cinema/download-job-event/get-download-job-event.js'
import { user } from '#/db/schemas/auth.js'
import { cinemaMediaFiles, cinemaMovies } from '#/db/schemas/cinema.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import type { StorageGateway } from '#/lib/storage-gateway.js'
import type { ModuleContext } from '#/server/modules.js'
import { removeMediaFile } from '#/services/cinema-library/index.js'
import { auditDuring } from '#test/support/audit.js'
import { addFileWithObjects, addMovie } from '#test/support/cinema-objects.js'
import { createTestContext } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// Runs once right before the next re-download cancel, to stage a finish that commits first.
let beforeCancel: (() => Promise<void>) | null = null

vi.mock(
  import('#/data/cinema/download-job/update-download-job-status.js'),
  async (importOriginal) => {
    const actual = await importOriginal()
    return {
      ...actual,
      cancelActiveRedownloadJobs: async (...args) => {
        const staged = beforeCancel
        beforeCancel = null
        await staged?.()
        return actual.cancelActiveRedownloadJobs(...args)
      },
    }
  },
)

let database: TestDatabase
let ctx: ModuleContext
let adminId: string
const deleted: string[] = []

async function addFile(): Promise<{
  fileId: string
  movieId: string
  tmdbId: number
}> {
  const objectId = `obj-${randomUUID()}`
  await ctx.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes: 500n })
  const [movie] = await ctx.db
    .insert(cinemaMovies)
    .values({ tmdbId: Math.floor(Math.random() * 1e9), title: 'Gone' })
    .returning()
  const [file] = await ctx.db
    .insert(cinemaMediaFiles)
    .values({
      objectId,
      filename: 'gone.mp4',
      container: 'mp4',
      movieId: movie!.id,
    })
    .returning()
  return { fileId: file!.id, movieId: movie!.id, tmdbId: movie!.tmdbId }
}

async function addJob(
  tmdbMovieId: number,
  kind: 'request' | 'redownload',
  status: 'queued' | 'downloading' = 'queued',
): Promise<string> {
  const [job] = await ctx.db
    .insert(cinemaDownloadJobs)
    .values({
      kind,
      status,
      tmdbMovieId,
      displayTitle: 'Gone',
      priority: 'low',
    })
    .returning()
  return job!.id
}

async function jobStatus(jobId: string): Promise<string> {
  const [job] = await ctx.db
    .select()
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.id, jobId))
  return job!.status
}

async function cancelledEvents(jobId: string) {
  return (await getDownloadJobEvents(ctx.db, jobId))
    .filter(({ event }) => event.kind === 'cancelled')
    .map(({ event }) => ({
      bySuperAdmin: fromJson(
        DOWNLOAD_JOB_EVENT_SCHEMAS.cancelled,
        event.details as JsonValue,
      ).bySuperAdmin,
      userId: event.userId,
    }))
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  const gateway = {
    delete: async (objectId: string) => {
      deleted.push(objectId)
    },
  } as unknown as StorageGateway
  ctx = createTestContext(database, { gateway })
  adminId = randomUUID()
  await ctx.db
    .insert(user)
    .values({ id: adminId, name: 'Admin', email: 'admin@example.com' })
})

afterAll(async () => {
  await database?.drop()
})

describe('removeMediaFile', () => {
  const actor = () => ({
    actorUserId: adminId,
    actorEmail: 'admin@example.com',
    ip: null,
    userAgent: null,
  })

  it('audits a manual delete with what was removed', async () => {
    const { fileId, movieId } = await addFile()
    const rows = await auditDuring(ctx.db, 'cinema.media_file_delete', () =>
      removeMediaFile(ctx, fileId, actor()),
    )
    expect(rows).toEqual([
      expect.objectContaining({
        actorUserId: adminId,
        targetType: 'media_file',
        targetId: fileId,
        before: {
          filename: 'gone.mp4',
          sizeBytes: '500',
          movieId,
          episodeId: null,
        },
      }),
    ])
  })

  it('releases every object the file owns', async () => {
    const before = new Set(
      (await ctx.db.select().from(iamObjectClaims)).map((c) => c.objectId),
    )
    const movie = await addMovie(database, Math.floor(Math.random() * 1e9))
    const { mediaFileId } = await addFileWithObjects(database, {
      movieId: movie.id,
    })
    const owned = (await ctx.db.select().from(iamObjectClaims))
      .map((c) => c.objectId)
      .filter((id) => !before.has(id))
    expect(owned).toHaveLength(6)

    deleted.length = 0
    expect(await removeMediaFile(ctx, mediaFileId)).toBe(true)

    expect([...deleted].sort()).toEqual([...owned].sort())
  })

  it('audits nothing without an actor or when the file is gone', async () => {
    const { fileId } = await addFile()
    const rows = await auditDuring(
      ctx.db,
      'cinema.media_file_delete',
      async () => {
        expect(await removeMediaFile(ctx, fileId)).toBe(true)
        expect(await removeMediaFile(ctx, fileId, actor())).toBe(false)
      },
    )
    expect(rows).toEqual([])
  })

  it("cancels the title's running re-download, so its finish cannot bring the file back", async () => {
    const { fileId, tmdbId } = await addFile()
    const redownload = await addJob(tmdbId, 'redownload', 'downloading')
    const other = await addFile()
    const otherRedownload = await addJob(other.tmdbId, 'redownload')

    expect(await removeMediaFile(ctx, fileId, actor())).toBe(true)

    expect(await jobStatus(redownload)).toBe('cancelled')
    expect(await cancelledEvents(redownload)).toEqual([
      { bySuperAdmin: true, userId: adminId },
    ])
    expect(await jobStatus(otherRedownload)).toBe('queued')
  })

  it('cancels a queued re-download as eviction does, without an actor', async () => {
    const { fileId, tmdbId } = await addFile()
    const redownload = await addJob(tmdbId, 'redownload')

    expect(await removeMediaFile(ctx, fileId)).toBe(true)

    expect(await jobStatus(redownload)).toBe('cancelled')
    expect(await cancelledEvents(redownload)).toEqual([
      { bySuperAdmin: false, userId: null },
    ])
  })

  it("leaves a viewer's request for the title alone", async () => {
    const { fileId, tmdbId } = await addFile()
    const request = await addJob(tmdbId, 'request')

    expect(await removeMediaFile(ctx, fileId)).toBe(true)

    expect(await jobStatus(request)).toBe('queued')
  })

  it('removes the swapped-in file when a re-download finished just before the delete', async () => {
    const { fileId, movieId } = await addFile()
    const [old] = await ctx.db
      .select()
      .from(cinemaMediaFiles)
      .where(eq(cinemaMediaFiles.id, fileId))
    const newObject = `obj-${randomUUID()}`
    let swappedId = ''
    beforeCancel = async () => {
      // What a finish does: the new file takes the title and keeps the old one's added time.
      await ctx.db
        .delete(cinemaMediaFiles)
        .where(eq(cinemaMediaFiles.id, fileId))
      await ctx.db
        .insert(iamObjectClaims)
        .values({ objectId: newObject, app: 'cinema', bytes: 700n })
      const [swapped] = await ctx.db
        .insert(cinemaMediaFiles)
        .values({
          objectId: newObject,
          filename: 'new.mp4',
          container: 'mp4',
          movieId,
          addedAt: old!.addedAt,
        })
        .returning()
      swappedId = swapped!.id
    }

    deleted.length = 0
    expect(await removeMediaFile(ctx, fileId, actor())).toBe(true)

    expect(
      await ctx.db
        .select()
        .from(cinemaMediaFiles)
        .where(eq(cinemaMediaFiles.movieId, movieId)),
    ).toEqual([])
    expect(swappedId).not.toBe('')
    expect(deleted).toContain(newObject)
  })

  it('leaves a file matched to the title some other way alone', async () => {
    const { fileId, movieId } = await addFile()
    const otherObject = `obj-${randomUUID()}`
    beforeCancel = async () => {
      await ctx.db
        .delete(cinemaMediaFiles)
        .where(eq(cinemaMediaFiles.id, fileId))
      await ctx.db
        .insert(iamObjectClaims)
        .values({ objectId: otherObject, app: 'cinema', bytes: 700n })
      await ctx.db.insert(cinemaMediaFiles).values({
        objectId: otherObject,
        filename: 'other.mp4',
        container: 'mp4',
        movieId,
        addedAt: new Date('2020-01-01T00:00:00Z'),
      })
    }

    expect(await removeMediaFile(ctx, fileId)).toBe(false)

    expect(
      await ctx.db
        .select()
        .from(cinemaMediaFiles)
        .where(eq(cinemaMediaFiles.movieId, movieId)),
    ).toHaveLength(1)
  })
})
