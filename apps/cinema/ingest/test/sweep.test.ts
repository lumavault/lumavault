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
import type { AddSubtitleInput, IngestEvent, Library, PreparedAudioTrack } from '#/types.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

interface RecordedSubtitle extends Omit<AddSubtitleInput, 'vttPath'> {
  vtt: string
}

interface StoredAudioTrack extends PreparedAudioTrack {
  renditionData: Buffer | null
}

class FakeLibrary implements Library {
  videos = new Map<
    string,
    { filename: string; data: Buffer; audioTracks: StoredAudioTrack[] }
  >()
  subtitles: RecordedSubtitle[] = []
  failWith: Error | null = null
  onAddSubtitle?: (input: AddSubtitleInput) => Promise<void> | void

  async checkSuperAdmin(): Promise<string> {
    return 'admin@example.com'
  }
  async addVideo(
    path: string,
    filename: string,
    options?: { audioTracks?: PreparedAudioTrack[] },
  ): Promise<string> {
    if (this.failWith) throw this.failWith
    const id = randomUUID()
    const audioTracks: StoredAudioTrack[] = []
    for (const track of options?.audioTracks ?? []) {
      audioTracks.push({
        ...track,
        renditionData: track.renditionPath
          ? await readFile(track.renditionPath)
          : null,
      })
    }
    this.videos.set(id, {
      filename,
      data: await readFile(path),
      audioTracks,
    })
    return id
  }
  async hasMediaFile(mediaFileId: string): Promise<boolean> {
    return this.videos.has(mediaFileId)
  }
  async addSubtitle(input: AddSubtitleInput): Promise<string> {
    await this.onAddSubtitle?.(input)
    this.subtitles.push({
      mediaFileId: input.mediaFileId,
      filename: input.filename,
      language: input.language,
      label: input.label,
      isDefault: input.isDefault,
      isForced: input.isForced,
      vtt: await readFile(input.vttPath, 'utf8'),
    })
    return randomUUID()
  }
  async listMediaFiles() {
    return []
  }
  async getMediaFileStream() {
    return { url: '', audioTracks: [] }
  }
  async updateMediaFileAudio() {}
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

  it('converts a release to MP4, uploads its subtitles directly, and leaves no archive behind', async () => {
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
      'uploading-subtitles',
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
    expect(await readdir(subtitleDir)).toEqual([])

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

    expect(library.subtitles).toHaveLength(2)
    expect(library.subtitles.map(({ vtt: _vtt, ...meta }) => meta)).toEqual([
      {
        mediaFileId,
        filename: '0.en.vtt',
        language: 'en',
        label: 'English',
        isDefault: false,
        isForced: false,
      },
      {
        mediaFileId,
        filename: '1.fr.vtt',
        language: 'fr',
        label: '',
        isDefault: false,
        isForced: false,
      },
    ])
    expect(library.subtitles[0]?.vtt).toMatch(/^WEBVTT/)
    expect(library.subtitles[0]?.vtt).toContain('Hello there')
  })

  it('archives remaining subtitles and still removes the source video on abort after AddMediaFile', async () => {
    const release = join(root, 'Abort.2020')
    await mkdir(release)
    await makeMkv(release, 'Abort.2020.mkv')
    await writeFile(join(release, 'Abort.2020.fr.srt'), SRT)

    const controller = new AbortController()
    library.onAddSubtitle = () => {
      controller.abort()
    }

    const summary = await runIngestSweep(
      library,
      root,
      options({ subtitleDir, signal: controller.signal }),
    )
    expect(summary).toEqual({ ingested: 1, failed: 0, removed: 1 })
    expect(await readdir(root)).toEqual([])
    expect(library.subtitles).toHaveLength(1)
    expect(library.subtitles[0]?.language).toBe('en')

    const [mediaFileId] = [...library.videos.keys()]
    const archive = join(subtitleDir, mediaFileId!)
    const manifest = JSON.parse(
      await readFile(join(archive, 'tracks.json'), 'utf8'),
    ) as { tracks: { language: string | null }[] }
    expect(manifest.tracks.map((t) => t.language)).toEqual(['fr'])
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

  it('packages multi-audio videos as fMP4 with per-track audio renditions and sanitized languages', async () => {
    const mkv = join(root, 'Dual.Audio.2024.mkv')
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
      'sine=frequency=440:duration=1',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:duration=1',
      '-map',
      '0',
      '-map',
      '1',
      '-map',
      '2',
      '-c:v',
      'mpeg4',
      '-c:a:0',
      'ac3',
      '-c:a:1',
      'aac',
      '-metadata:s:a:0',
      'language=eng',
      '-metadata:s:a:0',
      'title=English',
      '-metadata:s:a:1',
      'language=123',
      '-metadata:s:a:1',
      'title=Commentary',
      mkv,
    ])

    const summary = await runIngestSweep(
      library,
      root,
      options({ subtitleDir }),
    )
    expect(summary).toEqual({ ingested: 1, failed: 0, removed: 1 })

    const [, video] = [...library.videos][0]!
    expect(video.data.includes(Buffer.from('moof'))).toBe(true)
    expect(video.audioTracks).toHaveLength(2)
    expect(
      video.audioTracks.map(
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
        language: 'en',
        label: 'English',
        codec: 'aac',
        channels: 1,
        isDefault: true,
        renditionFilename: 'Dual.Audio.2024.audio.1.mp4',
      },
      {
        streamIndex: 2,
        language: '',
        label: 'Commentary',
        codec: 'aac',
        channels: 1,
        isDefault: false,
        renditionFilename: 'Dual.Audio.2024.audio.2.mp4',
      },
    ])

    for (const track of video.audioTracks) {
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
  })
})
