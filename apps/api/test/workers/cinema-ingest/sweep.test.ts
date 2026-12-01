import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getSubtitleTracksByMediaFileId } from '#/data/cinema/subtitle-track/get-subtitle-track.js'
import { cinemaMediaFiles } from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import {
  byteSize,
  type StorageGateway,
  type StoredObject,
  type UploadObjectInput,
} from '#/lib/storage-gateway.js'
import { runIngestSweep } from '#/workers/cinema-ingest/index.js'
import { toBytes } from '#test/support/bytes.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

class FakeGateway implements StorageGateway {
  objects = new Map<string, { stored: StoredObject; data: Uint8Array }>()
  failMimeType: string | null = null

  async stat(objectId: string): Promise<StoredObject | null> {
    return this.objects.get(objectId)?.stored ?? null
  }
  async readHead(): Promise<Uint8Array | null> {
    return null
  }
  async upload(input: UploadObjectInput): Promise<StoredObject> {
    if (input.mimeType === this.failMimeType) {
      throw new Error('gateway unavailable')
    }
    const stored: StoredObject = {
      id: randomUUID(),
      namespace: input.namespace,
      sizeBytes: BigInt(byteSize(input.bytes)),
      sha256Digest: '0'.repeat(64),
      mimeType: input.mimeType,
      filename: input.filename,
    }
    this.objects.set(stored.id, { stored, data: await toBytes(input.bytes) })
    return stored
  }
  async delete(objectId: string): Promise<void> {
    this.objects.delete(objectId)
  }
  async setThumbnail(): Promise<void> {}
}

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

const SRT = '1\n00:00:00,000 --> 00:00:00,900\nHello there\n'

// A one-second MKV with MPEG-4 Part 2 video and AC-3 audio, neither of which browsers play
// from MP4, plus an embedded English SRT track.
async function makeMkv(dir: string, name: string): Promise<string> {
  const srt = join(dir, 'embedded.srt')
  await writeFile(srt, SRT)
  const out = join(dir, name)
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=1:size=64x64:rate=10',
    '-f',
    'lavfi',
    '-i',
    'sine=duration=1',
    '-i',
    srt,
    '-map',
    '0',
    '-map',
    '1',
    '-map',
    '2',
    '-c:v',
    'mpeg4',
    '-c:a',
    'ac3',
    '-c:s',
    'srt',
    '-metadata:s:s:0',
    'language=eng',
    '-metadata:s:s:0',
    'title=English',
    out,
  ])
  await rm(srt)
  return out
}

const options = (
  overrides: Partial<Parameters<typeof runIngestSweep>[2]> = {},
) => ({
  settleMs: 0,
  // File times carry sub-millisecond precision, so keep the clock clearly ahead of them.
  now: () => Date.now() + 1_000,
  skipPaths: new Set<string>(),
  onVideoFailed: () => {},
  log: () => {},
  ...overrides,
})

describe.skipIf(!hasFfmpeg())('runIngestSweep', () => {
  let database: TestDatabase
  let gateway: FakeGateway
  let root: string

  beforeAll(async () => {
    database = await createTestDatabase()
    await pushAllSchemas(database)
  })

  afterAll(async () => {
    await database?.drop()
  })

  beforeEach(async () => {
    gateway = new FakeGateway()
    root = await mkdtemp(join(tmpdir(), 'lv-ingest-sweep-'))
  })

  it('converts a release to MP4, stores its subtitles, and empties the folder', async () => {
    const release = join(root, 'Some.Movie.2020.1080p')
    await mkdir(release)
    await makeMkv(release, 'Some.Movie.2020.1080p.mkv')
    await writeFile(join(release, 'Some.Movie.2020.1080p.fr.srt'), SRT)
    await writeFile(join(release, 'release.nfo'), 'info')

    const summary = await runIngestSweep(
      { db: database.db, gateway },
      root,
      options(),
    )
    expect(summary).toEqual({ ingested: 1, failed: 0, removed: 1 })
    expect(await readdir(root)).toEqual([])

    const [file] = await database.db
      .select()
      .from(cinemaMediaFiles)
      .where(eq(cinemaMediaFiles.filename, 'Some.Movie.2020.1080p.mp4'))
    expect(file).toMatchObject({ container: 'mp4', movieId: null })

    const mp4 = gateway.objects.get(file!.objectId)!
    expect(new TextDecoder().decode(mp4.data.subarray(4, 8))).toBe('ftyp')
    const streams = JSON.parse(
      execFileSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-print_format',
          'json',
          '-show_streams',
          '-i',
          'pipe:0',
        ],
        {
          input: mp4.data,
        },
      ).toString(),
    ).streams.map((s: { codec_name: string }) => s.codec_name)
    expect(streams).toEqual(['h264', 'aac'])

    const tracks = await getSubtitleTracksByMediaFileId(database.db, file!.id)
    expect(
      tracks.map((t) => ({
        language: t.language,
        label: t.label,
        position: t.position,
      })),
    ).toEqual([
      { language: 'eng', label: 'English', position: 0 },
      { language: 'fr', label: '', position: 1 },
    ])
    const vtt = new TextDecoder().decode(
      gateway.objects.get(tracks[0]!.objectId)!.data,
    )
    expect(vtt).toMatch(/^WEBVTT/)
    expect(vtt).toContain('Hello there')

    const claims = await database.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, tracks[1]!.objectId))
    expect(claims[0]).toMatchObject({ app: 'cinema', householdId: null })
  })

  it('keeps the source and releases uploaded objects when an upload fails', async () => {
    const video = await makeMkv(root, 'Broken.2021.mkv')
    gateway.failMimeType = 'text/vtt'
    const failed: string[] = []

    const summary = await runIngestSweep(
      { db: database.db, gateway },
      root,
      options({ onVideoFailed: (path) => failed.push(path) }),
    )
    expect(summary).toEqual({ ingested: 0, failed: 1, removed: 0 })
    expect(failed).toEqual([video])
    expect(await readdir(root)).toEqual(['Broken.2021.mkv'])
    expect(gateway.objects.size).toBe(0)
  })

  it('leaves downloads in progress and deletes releases with nothing to ingest', async () => {
    await writeFile(join(root, 'notes.txt'), 'x')
    await mkdir(join(root, 'Fresh.2022'))
    await writeFile(join(root, 'Fresh.2022', 'Fresh.2022.mkv.part'), 'x')

    const summary = await runIngestSweep(
      { db: database.db, gateway },
      root,
      options(),
    )
    expect(summary).toEqual({ ingested: 0, failed: 0, removed: 1 })
    expect(await readdir(root)).toEqual(['Fresh.2022'])
  })
})
