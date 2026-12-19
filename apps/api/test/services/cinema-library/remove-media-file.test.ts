import { randomUUID } from 'node:crypto'
import { user } from '#/db/schemas/auth.js'
import { cinemaMediaFiles, cinemaMovies } from '#/db/schemas/cinema.js'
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
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let database: TestDatabase
let ctx: ModuleContext
let adminId: string
const deleted: string[] = []

async function addFile(): Promise<{ fileId: string; movieId: string }> {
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
  return { fileId: file!.id, movieId: movie!.id }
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
})
