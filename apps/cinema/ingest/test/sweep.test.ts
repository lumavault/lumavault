import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runIngestSweep } from '#/sweep.js'
import type { IngestEvent, Library } from '#/types.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

class FakeLibrary implements Library {
  videos = new Map<string, { filename: string; data: Buffer }>()
  failWith: Error | null = null

  async checkSuperAdmin(): Promise<string> {
    return 'admin@example.com'
  }
  async addVideo(path: string, filename: string): Promise<string> {
    if (this.failWith) throw this.failWith
    const id = randomUUID()
    this.videos.set(id, { filename, data: await readFile(path) })
    return id
  }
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
  subtitleDir: '',
  settleMs: 0,
  // File times carry sub-millisecond precision, so keep the clock clearly ahead of them.
  now: () => Date.now() + 1_000,
  retryAt: new Map<string, number>(),
  onVideoFailed: () => 0,
  onEvent: () => {},
  ...overrides,
})

describe.skipIf(!hasFfmpeg())('runIngestSweep', () => {
  let library: FakeLibrary
  let root: string
  let subtitleDir: string

  beforeEach(async () => {
    library = new FakeLibrary()
    root = await mkdtemp(join(tmpdir(), 'lv-ingest-sweep-'))
    subtitleDir = await mkdtemp(join(tmpdir(), 'lv-ingest-subs-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(subtitleDir, { recursive: true, force: true })
  })

  it('converts a release to MP4, archives its subtitles, and empties the folder', async () => {
    const release = join(root, 'Some.Movie.2020.1080p')
    await mkdir(release)
    await makeMkv(release, 'Some.Movie.2020.1080p.mkv')
    await writeFile(join(release, 'Some.Movie.2020.1080p.fr.srt'), SRT)
    await writeFile(join(release, 'release.nfo'), 'info')

    const events: IngestEvent[] = []
    const summary = await runIngestSweep(
      library,
      root,
      options({ subtitleDir, onEvent: (e) => events.push(e) }),
    )
    expect(summary).toEqual({ ingested: 1, failed: 0, removed: 1 })

    const steps = events.flatMap((e) => (e.type === 'step' ? [e] : []))
    expect([...new Set(steps.map((e) => e.step))]).toEqual([
      'probing',
      'converting',
      'subtitles',
    ])
    expect(steps.filter((e) => e.step === 'converting').at(-1)?.percent).toBe(
      100,
    )
    expect(events[0]).toMatchObject({
      type: 'scan',
      releases: [
        { name: 'Some.Movie.2020.1080p', videos: [{ retryAt: null }] },
      ],
    })
    expect(events.at(-1)).toEqual({
      type: 'removed',
      release: 'Some.Movie.2020.1080p',
      hadVideos: true,
    })
    expect(await readdir(root)).toEqual([])

    const [mediaFileId, video] = [...library.videos][0]!
    expect(video.filename).toBe('Some.Movie.2020.1080p.mp4')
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
        { input: video.data },
      ).toString(),
    ).streams.map((s: { codec_name: string }) => s.codec_name)
    expect(streams).toEqual(['h264', 'aac'])

    const archive = join(subtitleDir, mediaFileId)
    expect((await readdir(archive)).sort()).toEqual([
      '0.eng.vtt',
      '1.fr.vtt',
      'tracks.json',
    ])
    expect(
      JSON.parse(await readFile(join(archive, 'tracks.json'), 'utf8')),
    ).toEqual({
      mediaFileId,
      tracks: [
        {
          file: '0.eng.vtt',
          language: 'eng',
          label: 'English',
          isDefault: false,
          isForced: false,
        },
        {
          file: '1.fr.vtt',
          language: 'fr',
          label: '',
          isDefault: false,
          isForced: false,
        },
      ],
    })
    const vtt = await readFile(join(archive, '0.eng.vtt'), 'utf8')
    expect(vtt).toMatch(/^WEBVTT/)
    expect(vtt).toContain('Hello there')
  })

  it('keeps the source and archives nothing when adding to the library fails', async () => {
    const video = await makeMkv(root, 'Broken.2021.mkv')
    library.failWith = new Error('api down')
    const failed: string[] = []

    const events: IngestEvent[] = []

    const summary = await runIngestSweep(
      library,
      root,
      options({
        subtitleDir,
        onVideoFailed: (path) => {
          failed.push(path)
          return 42
        },
        onEvent: (e) => events.push(e),
      }),
    )
    expect(summary).toEqual({ ingested: 0, failed: 1, removed: 0 })
    expect(failed).toEqual([video])
    expect(events.at(-1)).toEqual({
      type: 'failed',
      video,
      message: 'api down',
      retryAt: 42,
    })
    expect(await readdir(root)).toEqual(['Broken.2021.mkv'])
    expect(await readdir(subtitleDir)).toEqual([])
  })

  it('leaves downloads in progress and deletes releases with nothing to ingest', async () => {
    await writeFile(join(root, 'notes.txt'), 'x')
    await mkdir(join(root, 'Fresh.2022'))
    await writeFile(join(root, 'Fresh.2022', 'Fresh.2022.mkv.part'), 'x')

    const summary = await runIngestSweep(
      library,
      root,
      options({ subtitleDir }),
    )
    expect(summary).toEqual({ ingested: 0, failed: 0, removed: 1 })
    expect(await readdir(root)).toEqual(['Fresh.2022'])
  })
})
