import { createVideoVariant } from '#/data/cinema/video-variant/create-video-variant.js'
import { cinemaMediaFiles, cinemaObjectLayouts } from '#/db/schemas/cinema.js'
import {
  listMediaFilesWantingCopies,
  planCopies,
  type ProbedVideo,
} from '#/services/cinema-library/index.js'
import { addMovie, claimObject } from '#test/support/cinema-objects.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

function video(overrides: Partial<ProbedVideo>): ProbedVideo {
  return {
    width: 1920,
    height: 1080,
    codec: 'h264',
    range: 'sdr',
    dolbyVisionProfile: null,
    bitrate: 8_000_000,
    ...overrides,
  }
}

function sizes(probe: ProbedVideo, hevc4k = false): string[] {
  return planCopies(probe, { hevc4k }).map(
    (copy) => `${copy.kind} ${copy.width}x${copy.height}`,
  )
}

describe('planCopies', () => {
  it('gives a 1080p H.264 file 720p and 480p copies', () => {
    expect(sizes(video({}))).toEqual([
      'h264_720p 1280x720',
      'h264_480p 854x480',
    ])
  })

  it('gives a 1080p HEVC file an own-size H.264 copy first, then 720p and 480p', () => {
    expect(sizes(video({ codec: 'hevc' }))).toEqual([
      'h264_1080p 1920x1080',
      'h264_720p 1280x720',
      'h264_480p 854x480',
    ])
  })

  it('fits a 2560x1080 HEVC file into the 1080p box at 1920x810', () => {
    expect(sizes(video({ width: 2560, height: 1080, codec: 'hevc' }))[0]).toBe(
      'h264_1080p 1920x810',
    )
  })

  it('gives a 4K HEVC remux 1080p, 720p and 480p copies while the 4K rule is off', () => {
    const remux = video({
      width: 3840,
      height: 2160,
      codec: 'hevc',
      range: 'pq',
      bitrate: 60_000_000,
    })
    expect(sizes(remux)).toEqual([
      'h264_1080p 1920x1080',
      'h264_720p 1280x720',
      'h264_480p 854x480',
    ])
    expect(planCopies(remux).map((copy) => copy.toneMap)).toEqual([
      'pq_to_sdr',
      'pq_to_sdr',
      'pq_to_sdr',
    ])
  })

  it('adds the 4K HEVC copy last once the rule is on, only above 40 Mbps', () => {
    const remux = video({
      width: 3840,
      height: 2160,
      codec: 'hevc',
      range: 'pq',
      bitrate: 60_000_000,
    })
    const plan = planCopies(remux, { hevc4k: true })
    expect(plan.at(-1)).toMatchObject({
      kind: 'hevc_4k',
      codec: 'hevc',
      width: 3840,
      height: 2160,
      toneMap: 'none',
    })
    expect(
      planCopies({ ...remux, bitrate: 30_000_000 }, { hevc4k: true }).map(
        (copy) => copy.kind,
      ),
    ).not.toContain('hevc_4k')
  })

  it('gives a Dolby Vision 5 file no copies', () => {
    expect(
      planCopies(
        video({
          width: 3840,
          height: 2160,
          codec: 'hevc',
          range: 'pq',
          dolbyVisionProfile: 5,
        }),
        { hevc4k: true },
      ),
    ).toEqual([])
  })

  it('gives a 480p H.264 file none and maps HLG for an HLG file', () => {
    expect(sizes(video({ width: 720, height: 404 }))).toEqual([])
    expect(
      planCopies(video({ codec: 'av1', range: 'hlg' })).map(
        (copy) => copy.toneMap,
      ),
    ).toEqual(['hlg_to_sdr', 'hlg_to_sdr', 'hlg_to_sdr'])
  })
})

describe('listMediaFilesWantingCopies', () => {
  let database: TestDatabase

  beforeAll(async () => {
    database = await createTestDatabase()
    await pushAllSchemas(database)
  })

  afterAll(async () => {
    await database?.drop()
  })

  async function addVariant(
    mediaFileId: string,
    layout: { codec: string; width: number; height: number },
  ): Promise<void> {
    const objectId = await claimObject(database, 1000n)
    await createVideoVariant(database.db, mediaFileId, objectId)
    await database.db.insert(cinemaObjectLayouts).values({
      objectId,
      sizeBytes: 1_000_000_000,
      ...layout,
      videoRange: 'sdr',
      fragments: [],
    })
  }

  let nextTmdbId = 1

  async function addFile(
    original?: { codec: string; width: number; height: number },
    matched = true,
  ): Promise<string> {
    const movie = matched ? await addMovie(database, nextTmdbId++) : null
    const [file] = await database.db
      .insert(cinemaMediaFiles)
      .values({
        objectId: await claimObject(database, 1000n),
        filename: 'video.mp4',
        container: 'mp4',
        movieId: movie?.id ?? null,
      })
      .returning()
    if (original) {
      await addVariant(file!.id, original)
    }
    return file!.id
  }

  async function wanted(mediaFileId: string): Promise<string[] | undefined> {
    const files = await listMediaFilesWantingCopies(database.db, {
      hevc4k: false,
    })
    return files
      .find((file) => file.mediaFileId === mediaFileId)
      ?.copies.map((copy) => copy.kind)
  }

  const h264 = { codec: 'avc1.640028', width: 1920, height: 800 }

  it('wants the copies a file lacks, and no kind it failed again', async () => {
    const fileId = await addFile(h264)
    expect(await wanted(fileId)).toEqual(['h264_720p', 'h264_480p'])

    await addVariant(fileId, { codec: 'avc1.64001f', width: 1280, height: 534 })
    expect(await wanted(fileId)).toEqual(['h264_480p'])

    await database.db
      .update(cinemaMediaFiles)
      .set({ failedCopyKinds: ['h264_480p'] })
      .where(eq(cinemaMediaFiles.id, fileId))
    expect(await wanted(fileId)).toBeUndefined()
  })

  it('counts a 4K HEVC original as no copy of itself', async () => {
    const fileId = await addFile({
      codec: 'hvc1.2.4.L153.B0',
      width: 3840,
      height: 2160,
    })
    expect(await wanted(fileId)).toEqual([
      'h264_1080p',
      'h264_720p',
      'h264_480p',
    ])
  })

  it('leaves a file out while a copy has no saved layout, and unmatched files', async () => {
    const fileId = await addFile(h264)
    await createVideoVariant(
      database.db,
      fileId,
      await claimObject(database, 10n),
    )
    expect(await wanted(fileId)).toBeUndefined()
    expect(await wanted(await addFile(h264, false))).toBeUndefined()
  })

  it('leaves out Dolby Vision 5 and files with no saved layout', async () => {
    const dolbyVision = await addFile({
      codec: 'dvh1.05.06',
      width: 3840,
      height: 2160,
    })
    const unsaved = await addFile()
    await createVideoVariant(
      database.db,
      unsaved,
      await claimObject(database, 10n),
    )
    expect(await wanted(dolbyVision)).toBeUndefined()
    expect(await wanted(unsaved)).toBeUndefined()
  })
})
