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
import { eq } from 'drizzle-orm'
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
})
