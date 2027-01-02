import { randomUUID } from 'node:crypto'
import { createObjectLayout } from '#/data/cinema/object-layout/create-object-layout.js'
import { listObjectLayouts } from '#/data/cinema/object-layout/get-object-layout.js'
import {
  cinemaAudioTracks,
  cinemaMediaFiles,
  cinemaObjectLayouts,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import type { StorageGateway } from '#/lib/storage-gateway.js'
import { loadModules, workerDefinitions } from '#/server/modules.js'
import {
  CINEMA_OBJECT_LAYOUTS_WORKER_ID,
  saveMissingObjectLayouts,
} from '#/workers/cinema-object-layouts/index.js'
import { createTestContext } from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { aacFmp4, h264Fmp4, type SyntheticFmp4 } from '#test/support/fmp4.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
let ctx: ReturnType<typeof createTestContext>
let objects: Map<string, SyntheticFmp4>
let failReads: Set<string>
// Objects the fake Gateway reports as larger than a Postgres bigint, so their insert fails.
let hugeSize: Set<string>

const readRange = async (objectId: string, start: number, length: number) => {
  if (failReads.has(objectId)) {
    throw new Error('gateway unavailable')
  }
  return objects.get(objectId)!.bytes.subarray(start, start + length)
}

async function claim(
  prefix: string,
  object: SyntheticFmp4 | null,
  releasedAt: Date | null = null,
) {
  const objectId = `obj-${prefix}-${randomUUID()}`
  await database.db.insert(iamObjectClaims).values({
    objectId,
    app: 'cinema',
    bytes: BigInt(object?.bytes.byteLength ?? 1),
    releasedAt,
  })
  if (object) {
    objects.set(objectId, object)
  }
  return objectId
}

// A media file with a video variant and one surround track that has an AAC and a stereo fallback.
async function insertFile(options: { releasedVideo?: boolean } = {}) {
  const video = await claim(
    'video',
    h264Fmp4(),
    options.releasedVideo ? new Date() : null,
  )
  const audio = await claim('audio', aacFmp4())
  const fallback = await claim('fallback', aacFmp4())
  const stereoFallback = await claim('stereo-fallback', aacFmp4())
  const [file] = await database.db
    .insert(cinemaMediaFiles)
    .values({ filename: 'movie.mp4' })
    .returning()
  await database.db
    .insert(cinemaVideoVariants)
    .values({ mediaFileId: file!.id, objectId: video })
  await database.db.insert(cinemaAudioTracks).values({
    mediaFileId: file!.id,
    streamIndex: 0,
    language: 'en',
    codec: 'eac3',
    channels: 6,
    objectId: audio,
    aacFallbackObjectId: fallback,
    stereoFallbackObjectId: stereoFallback,
  })
  return { video, audio, fallback, stereoFallback }
}

beforeAll(async () => {
  database = await createTestDatabase()
  const gateway = {
    async stat(objectId: string) {
      const object = objects.get(objectId)
      if (!object) {
        return null
      }
      return {
        sizeBytes: hugeSize.has(objectId)
          ? 2n ** 63n
          : BigInt(object.bytes.byteLength),
      }
    },
  } as unknown as StorageGateway
  ctx = createTestContext(database, { gateway })
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  objects = new Map()
  failReads = new Set()
  hugeSize = new Set()
  await ctx.db.delete(cinemaObjectLayouts)
  await ctx.db.delete(cinemaAudioTracks)
  await ctx.db.delete(cinemaVideoVariants)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(iamObjectClaims)
})

describe('saveMissingObjectLayouts', () => {
  it('saves the layout of every video variant, audio track and fallback', async () => {
    const { video, audio, fallback, stereoFallback } = await insertFile()

    const summary = await saveMissingObjectLayouts(ctx, readRange)
    expect(summary).toEqual({ saved: 4, failed: 0, pruned: 0 })
    const ids = [video, audio, fallback, stereoFallback]
    const layouts = await listObjectLayouts(ctx.db, ids)
    expect([...layouts.keys()].sort()).toEqual(ids.sort())
    expect(layouts.get(video)).toMatchObject({
      codec: 'avc1.64001F',
      width: 1280,
      height: 720,
      videoRange: 'sdr',
      initLength: objects.get(video)!.initLength,
      fragments: objects.get(video)!.fragments,
    })
    expect(layouts.get(fallback)?.codec).toBe('mp4a.40.2')
    expect(layouts.get(stereoFallback)?.codec).toBe('mp4a.40.2')

    // Saved objects are not parsed again.
    expect(await saveMissingObjectLayouts(ctx, readRange)).toEqual({
      saved: 0,
      failed: 0,
      pruned: 0,
    })
  })

  it('parses at most one batch a pass', async () => {
    await insertFile()
    expect(
      (await saveMissingObjectLayouts(ctx, readRange, { batchSize: 3 })).saved,
    ).toBe(3)
    expect(
      (await saveMissingObjectLayouts(ctx, readRange, { batchSize: 3 })).saved,
    ).toBe(1)
  })

  it('counts a failed read and tries the object again on the next pass', async () => {
    const { video } = await insertFile()
    failReads.add(video)
    const errors: unknown[] = []
    const summary = await saveMissingObjectLayouts(ctx, readRange, {
      onError: (err) => errors.push(err),
    })
    expect(summary).toEqual({ saved: 3, failed: 1, pruned: 0 })
    expect(errors).toHaveLength(1)

    failReads.clear()
    expect((await saveMissingObjectLayouts(ctx, readRange)).saved).toBe(1)
  })

  it('sweeps the newest objects first, so one that keeps failing never holds back a new finish', async () => {
    const old = await insertFile()
    for (const id of Object.values(old)) {
      failReads.add(id)
    }
    await ctx.db
      .update(iamObjectClaims)
      .set({ claimedAt: new Date('2026-01-01T00:00:00Z') })
    const fresh = await insertFile()

    expect(
      await saveMissingObjectLayouts(ctx, readRange, { batchSize: 4 }),
    ).toEqual({ saved: 4, failed: 0, pruned: 0 })
    const saved = await listObjectLayouts(ctx.db, Object.values(fresh))
    expect(saved.size).toBe(4)
  })

  it('counts an object whose layout insert fails as failed and saves it next pass', async () => {
    const { video } = await insertFile()
    hugeSize.add(video)
    const errors: unknown[] = []
    expect(
      await saveMissingObjectLayouts(ctx, readRange, {
        onError: (err) => errors.push(err),
      }),
    ).toEqual({ saved: 3, failed: 1, pruned: 0 })
    expect(errors).toHaveLength(1)
    expect((await listObjectLayouts(ctx.db, [video])).size).toBe(0)

    hugeSize.clear()
    expect((await saveMissingObjectLayouts(ctx, readRange)).saved).toBe(1)
  })

  it('skips released objects and deletes the layouts of objects released since', async () => {
    const { video } = await insertFile({ releasedVideo: true })
    const { audio } = await insertFile()
    expect((await saveMissingObjectLayouts(ctx, readRange)).saved).toBe(7)
    expect((await listObjectLayouts(ctx.db, [video])).size).toBe(0)

    // A layout saved before its object was released is deleted.
    const layout = (await listObjectLayouts(ctx.db, [audio])).get(audio)!
    const released = await claim('old', h264Fmp4(), new Date())
    await createObjectLayout(ctx.db, released, layout)
    expect((await saveMissingObjectLayouts(ctx, readRange)).pruned).toBe(1)
    expect((await listObjectLayouts(ctx.db, [released, audio])).size).toBe(1)
  })

  it('registers the sweep as a Portal worker', async () => {
    const ids = workerDefinitions(await loadModules()).map(
      (worker) => worker.id,
    )
    expect(ids).toContain(CINEMA_OBJECT_LAYOUTS_WORKER_ID)
  })
})
