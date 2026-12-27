import { createVideoVariant } from '#/data/cinema/video-variant/create-video-variant.js'
import {
  getVideoVariantByObjectId,
  listVideoVariantsByMediaFileId,
} from '#/data/cinema/video-variant/get-video-variant.js'
import { cinemaMediaFiles, cinemaVideoVariants } from '#/db/schemas/cinema.js'
import { claimObject } from '#test/support/cinema-objects.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let database: TestDatabase

beforeAll(async () => {
  database = await createTestDatabase()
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
  it('finds a variant by its object and lists the oldest one first', async () => {
    const mediaFileId = await addFile()
    expect(
      await listVideoVariantsByMediaFileId(database.db, mediaFileId),
    ).toEqual([])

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

    const listed = await listVideoVariantsByMediaFileId(
      database.db,
      mediaFileId,
    )
    expect(listed.map((variant) => variant.id)).toEqual([first.id, later.id])
    expect(
      (await getVideoVariantByObjectId(database.db, later.objectId))?.id,
    ).toBe(later.id)
    expect(await getVideoVariantByObjectId(database.db, 'missing')).toBeNull()
    expect(
      await listVideoVariantsByMediaFileId(database.db, 'not-a-uuid'),
    ).toEqual([])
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

    const rows = await listVideoVariantsByMediaFileId(database.db, mediaFileId)
    expect(rows.map((row) => row.objectId)).toEqual(objectIds)
  })
})
