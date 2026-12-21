import { createVideoVariant } from '#/data/cinema/video-variant/create-video-variant.js'
import {
  getFirstVideoVariant,
  getVideoVariantByObjectId,
} from '#/data/cinema/video-variant/get-video-variant.js'
import { cinemaMediaFiles, cinemaVideoVariants } from '#/db/schemas/cinema.js'
import { claimObject } from '#test/support/cinema-objects.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let database: TestDatabase

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
})

afterAll(async () => {
  await database?.drop()
})

async function addFile(): Promise<string> {
  const [file] = await database.db
    .insert(cinemaMediaFiles)
    .values({
      objectId: await claimObject(database, 1000n),
      filename: 'video.mp4',
      container: 'mp4',
    })
    .returning()
  return file!.id
}

describe('video variants', () => {
  it('finds a variant by its object and plays the oldest one', async () => {
    const mediaFileId = await addFile()
    expect(await getFirstVideoVariant(database.db, mediaFileId)).toBeNull()

    const later = await createVideoVariant(
      database.db,
      mediaFileId,
      await claimObject(database, 10n),
    )
    const first = await createVideoVariant(
      database.db,
      mediaFileId,
      await claimObject(database, 10n),
    )
    await database.db
      .update(cinemaVideoVariants)
      .set({ createdAt: new Date('2026-01-01T00:00:00Z') })
      .where(eq(cinemaVideoVariants.id, first.id))

    expect((await getFirstVideoVariant(database.db, mediaFileId))?.id).toBe(
      first.id,
    )
    expect(
      (await getVideoVariantByObjectId(database.db, later.objectId))?.id,
    ).toBe(later.id)
    expect(await getVideoVariantByObjectId(database.db, 'missing')).toBeNull()
    expect(await getFirstVideoVariant(database.db, 'not-a-uuid')).toBeNull()
  })
  it('keeps the order variants were added in one transaction, so a copy never plays first', async () => {
    const mediaFileId = await addFile()
    const objectIds: string[] = []
    for (let i = 0; i < 6; i++) {
      objectIds.push(await claimObject(database, 10n))
    }
    await database.db.transaction(async (tx) => {
      for (const objectId of objectIds) {
        await createVideoVariant(tx, mediaFileId, objectId)
      }
    })

    expect(
      (await getFirstVideoVariant(database.db, mediaFileId))?.objectId,
    ).toBe(objectIds[0])
    const rows = await database.db
      .select()
      .from(cinemaVideoVariants)
      .where(eq(cinemaVideoVariants.mediaFileId, mediaFileId))
      .orderBy(asc(cinemaVideoVariants.createdAt), asc(cinemaVideoVariants.id))
    expect(rows.map((row) => row.objectId)).toEqual(objectIds)
  })
})
