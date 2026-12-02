import { execFileSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseBackfillArgs, runBackfillAudio } from '#/backfill-audio.js'
import type {
  Library,
  ListedMediaFile,
  MediaFileStream,
  PreparedAudioTrack,
  RecordedAudioTrack,
  UpdateMediaFileAudioInput,
} from '#/types.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

interface RecordedAudioUpdate {
  mediaFileId: string
  videoFilename?: string
  videoData: Buffer | null
  audioTracks: (PreparedAudioTrack & { renditionData: Buffer | null })[]
}

class FakeBackfillLibrary implements Library {
  files: ListedMediaFile[] = []
  streams = new Map<string, MediaFileStream>()
  updates: RecordedAudioUpdate[] = []
  streamRequests: string[] = []
  failForId: string | null = null

  async checkSuperAdmin(): Promise<string> {
    return 'admin@example.com'
  }
  async addVideo(): Promise<string> {
    return 'unused'
  }
  async hasMediaFile(): Promise<boolean> {
    return true
  }
  async addSubtitle(): Promise<string> {
    return 'unused'
  }
  async listMediaFiles(): Promise<ListedMediaFile[]> {
    return [...this.files]
  }
  async getMediaFileStream(mediaFileId: string): Promise<MediaFileStream> {
    this.streamRequests.push(mediaFileId)
    if (this.failForId === mediaFileId) {
      throw new Error('stream lookup failed')
    }
    const stream = this.streams.get(mediaFileId)
    if (!stream) {
      throw new Error(`no stream configured for ${mediaFileId}`)
    }
    return stream
  }
  async updateMediaFileAudio(input: UpdateMediaFileAudioInput): Promise<void> {
    const audioTracks = []
    for (const track of input.audioTracks) {
      audioTracks.push({
        ...track,
        renditionData: track.renditionPath
          ? await readFile(track.renditionPath)
          : null,
      })
    }
    this.updates.push({
      mediaFileId: input.mediaFileId,
      videoFilename: input.videoFilename,
      videoData: input.videoPath ? await readFile(input.videoPath) : null,
      audioTracks,
    })
  }
}

interface MediaServer {
  baseUrl: string
  close(): Promise<void>
}

async function startRangeServer(
  assets: Map<string, Buffer>,
): Promise<MediaServer> {
  const server: Server = createServer((req, res) => {
    const key = (req.url ?? '').replace(/^\/+/, '')
    const data = assets.get(key)
    if (!data) {
      res.writeHead(404)
      res.end()
      return
    }
    const range = req.headers.range
    if (range) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range)
      if (match) {
        const start = Number(match[1])
        const end = match[2] ? Math.min(Number(match[2]), data.length - 1) : data.length - 1
        const slice = data.subarray(start, end + 1)
        res.writeHead(206, {
          'Content-Type': 'video/mp4',
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${data.length}`,
          'Content-Length': String(slice.length),
        })
        res.end(slice)
        return
      }
    }
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(data.length),
    })
    res.end(data)
  })

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('failed to bind range test server')
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  }
}

function makeMp4(
  dir: string,
  name: string,
  audioTracks: { frequency: number; language: string; title: string }[],
): Buffer {
  const out = join(dir, name)
  const args = [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=1:size=64x64:rate=10',
  ]
  for (const track of audioTracks) {
    args.push('-f', 'lavfi', '-i', `sine=frequency=${track.frequency}:duration=1`)
  }
  args.push('-map', '0:v:0')
  audioTracks.forEach((_track, i) => {
    args.push('-map', `${i + 1}:a:0`)
  })
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p')
  if (audioTracks.length > 0) {
    args.push('-c:a', 'aac')
  }
  audioTracks.forEach((track, i) => {
    args.push(
      `-metadata:s:a:${i}`,
      `language=${track.language}`,
      `-metadata:s:a:${i}`,
      `title=${track.title}`,
    )
  })
  args.push('-movflags', '+faststart', out)
  execFileSync('ffmpeg', args)
  return execFileSync('cat', [out])
}

describe('parseBackfillArgs', () => {
  it('parses filter, limit, dry-run, and pnpm -- separator', () => {
    expect(parseBackfillArgs([])).toEqual({
      filter: undefined,
      limit: undefined,
      dryRun: false,
    })
    expect(
      parseBackfillArgs(['--', '--filter', 'Dune', '--limit', '5', '--dry-run']),
    ).toEqual({
      filter: 'Dune',
      limit: 5,
      dryRun: true,
    })
    expect(parseBackfillArgs(['--filter=arrival', '--limit=2'])).toEqual({
      filter: 'arrival',
      limit: 2,
      dryRun: false,
    })
  })

  it('rejects missing values, non-positive limits, and unknown flags', () => {
    expect(() => parseBackfillArgs(['--filter'])).toThrow('--filter requires')
    expect(() => parseBackfillArgs(['--limit', '0'])).toThrow('positive integer')
    expect(() => parseBackfillArgs(['--limit', 'abc'])).toThrow('positive integer')
    expect(() => parseBackfillArgs(['--wat'])).toThrow('unknown argument')
  })
})

describe.skipIf(!hasFfmpeg())('runBackfillAudio', () => {
  let workDir: string
  let fixtureDir: string
  let assets: Map<string, Buffer>
  let server: MediaServer

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'lv-backfill-work-'))
    fixtureDir = await mkdtemp(join(tmpdir(), 'lv-backfill-fixtures-'))
    assets = new Map<string, Buffer>()
    assets.set(
      'silent.mp4',
      makeMp4(fixtureDir, 'silent.mp4', []),
    )
    assets.set(
      'single.mp4',
      makeMp4(fixtureDir, 'single.mp4', [
        { frequency: 440, language: 'eng', title: 'English' },
      ]),
    )
    assets.set(
      'dual.mp4',
      makeMp4(fixtureDir, 'dual.mp4', [
        { frequency: 440, language: 'tur', title: 'Turkish' },
        { frequency: 880, language: 'eng', title: 'English' },
      ]),
    )
    server = await startRangeServer(assets)
  })

  afterEach(async () => {
    await server?.close()
    await rm(workDir, { recursive: true, force: true })
    await rm(fixtureDir, { recursive: true, force: true })
  })

  function recordedTrack(): RecordedAudioTrack {
    return {
      id: 'existing-track-1',
      streamIndex: 1,
      language: 'en',
      label: 'English',
      codec: 'aac',
      channels: 2,
      isDefault: true,
    }
  }

  it('skips files with existing audio tracks or zero streams, records single-audio without download, and remuxes multi-audio in place', async () => {
    const library = new FakeBackfillLibrary()
    library.files = [
      { id: 'f-done', objectId: 'o-done', filename: 'Already.Done.mp4', sizeBytes: 100n },
      { id: 'f-silent', objectId: 'o-silent', filename: 'No.Audio.mp4', sizeBytes: 100n },
      { id: 'f-single', objectId: 'o-single', filename: 'Single.Audio.mp4', sizeBytes: 100n },
      { id: 'f-dual', objectId: 'o-dual', filename: 'Dual.Audio.2024.mp4', sizeBytes: 100n },
    ]
    library.streams.set('f-done', {
      url: `${server.baseUrl}/does-not-exist.mp4`,
      audioTracks: [recordedTrack()],
    })
    library.streams.set('f-silent', {
      url: `${server.baseUrl}/silent.mp4`,
      audioTracks: [],
    })
    library.streams.set('f-single', {
      url: `${server.baseUrl}/single.mp4`,
      audioTracks: [],
    })
    library.streams.set('f-dual', {
      url: `${server.baseUrl}/dual.mp4`,
      audioTracks: [],
    })

    const downloadedUrls: string[] = []
    const trackingFetch: typeof globalThis.fetch = (input, init) => {
      downloadedUrls.push(String(input))
      return globalThis.fetch(input, init)
    }

    const logs: string[] = []
    const summary = await runBackfillAudio(library, {
      workDir,
      log: (line) => logs.push(line),
      fetch: trackingFetch,
    })

    expect(summary).toEqual({
      scanned: 4,
      skipped: 2,
      recordedSingle: 1,
      remuxedMulti: 1,
      failed: 0,
    })

    // Only the multi-audio file was downloaded; the single-audio file was probed directly over HTTP ranges.
    expect(downloadedUrls).toEqual([`${server.baseUrl}/dual.mp4`])
    expect(library.updates).toHaveLength(2)

    const singleUpdate = library.updates[0]!
    expect(singleUpdate.mediaFileId).toBe('f-single')
    expect(singleUpdate.videoData).toBeNull()
    expect(singleUpdate.audioTracks).toEqual([
      {
        streamIndex: 1,
        language: 'en',
        label: 'English',
        codec: 'aac',
        channels: 1,
        isDefault: true,
        renditionData: null,
      },
    ])

    const dualUpdate = library.updates[1]!
    expect(dualUpdate.mediaFileId).toBe('f-dual')
    expect(dualUpdate.videoFilename).toBe('Dual.Audio.2024.mp4')
    expect(dualUpdate.videoData).not.toBeNull()
    expect(dualUpdate.videoData!.includes(Buffer.from('moof'))).toBe(true)
    expect(dualUpdate.audioTracks).toHaveLength(2)
    expect(
      dualUpdate.audioTracks.map(
        ({
          streamIndex,
          language,
          label,
          codec,
          channels,
          isDefault,
          renditionFilename,
        }) => ({
          streamIndex,
          language,
          label,
          codec,
          channels,
          isDefault,
          renditionFilename,
        }),
      ),
    ).toEqual([
      {
        streamIndex: 1,
        language: 'tr',
        label: 'Turkish',
        codec: 'aac',
        channels: 1,
        isDefault: true,
        renditionFilename: 'Dual.Audio.2024.audio.1.mp4',
      },
      {
        streamIndex: 2,
        language: 'en',
        label: 'English',
        codec: 'aac',
        channels: 1,
        isDefault: false,
        renditionFilename: 'Dual.Audio.2024.audio.2.mp4',
      },
    ])

    for (const track of dualUpdate.audioTracks) {
      expect(track.renditionData).not.toBeNull()
      expect(track.renditionData!.includes(Buffer.from('moof'))).toBe(true)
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
          { input: track.renditionData! },
        ).toString(),
      ).streams as { codec_type: string; codec_name: string }[]
      expect(streams).toHaveLength(1)
      expect(streams[0]?.codec_type).toBe('audio')
      expect(streams[0]?.codec_name).toBe('aac')
    }

    // All temporary per-file work directories were cleaned up.
    expect(await readdir(workDir)).toEqual([])
    expect(logs.some((l) => l.includes('skipped (already has 1 audio track)'))).toBe(true)
    expect(logs.some((l) => l.includes('skipped (no audio streams)'))).toBe(true)
    expect(logs.some((l) => l.includes('recorded 1 audio track'))).toBe(true)
    expect(logs.some((l) => l.includes('backfilled 2 audio tracks (tr, en)'))).toBe(true)
  })

  it('supports --dry-run without downloading videos or calling updateMediaFileAudio', async () => {
    const library = new FakeBackfillLibrary()
    library.files = [
      { id: 'f-single', objectId: 'o-single', filename: 'Single.mp4', sizeBytes: 100n },
      { id: 'f-dual', objectId: 'o-dual', filename: 'Dual.mp4', sizeBytes: 100n },
    ]
    library.streams.set('f-single', {
      url: `${server.baseUrl}/single.mp4`,
      audioTracks: [],
    })
    library.streams.set('f-dual', {
      url: `${server.baseUrl}/dual.mp4`,
      audioTracks: [],
    })

    let fetchCalls = 0
    const logs: string[] = []
    const summary = await runBackfillAudio(library, {
      dryRun: true,
      workDir,
      log: (line) => logs.push(line),
      fetch: (input, init) => {
        fetchCalls += 1
        return globalThis.fetch(input, init)
      },
    })

    expect(summary).toEqual({
      scanned: 2,
      skipped: 0,
      recordedSingle: 1,
      remuxedMulti: 1,
      failed: 0,
    })
    expect(fetchCalls).toBe(0)
    expect(library.updates).toHaveLength(0)
    expect(logs.some((l) => l.includes('would record 1 audio track'))).toBe(true)
    expect(logs.some((l) => l.includes('would remux 2 audio tracks (tr, en)'))).toBe(true)
    expect(await readdir(workDir)).toEqual([])
  })

  it('applies case-insensitive --filter, enforces --limit, and continues past per-file failures', async () => {
    const library = new FakeBackfillLibrary()
    library.files = [
      { id: 'f-1', objectId: 'o-1', filename: 'Dune.Part.One.mp4', sizeBytes: 100n },
      { id: 'f-2', objectId: 'o-2', filename: 'Arrival.mp4', sizeBytes: 100n },
      { id: 'f-3', objectId: 'o-3', filename: 'dune.part.two.mp4', sizeBytes: 100n },
      { id: 'f-4', objectId: 'o-4', filename: 'Dune.Messiah.mp4', sizeBytes: 100n },
    ]
    library.failForId = 'f-1'
    library.streams.set('f-3', {
      url: `${server.baseUrl}/single.mp4`,
      audioTracks: [],
    })
    library.streams.set('f-4', {
      url: `${server.baseUrl}/single.mp4`,
      audioTracks: [],
    })

    const logs: string[] = []
    const summary = await runBackfillAudio(library, {
      filter: 'DUNE',
      limit: 2,
      workDir,
      log: (line) => logs.push(line),
    })

    expect(summary).toEqual({
      scanned: 2,
      skipped: 0,
      recordedSingle: 1,
      remuxedMulti: 0,
      failed: 1,
    })
    expect(library.streamRequests).toEqual(['f-1', 'f-3'])
    expect(library.updates.map((u) => u.mediaFileId)).toEqual(['f-3'])
    expect(logs.some((l) => l.includes('failed: stream lookup failed'))).toBe(true)
    expect(await readdir(workDir)).toEqual([])
  })
})
