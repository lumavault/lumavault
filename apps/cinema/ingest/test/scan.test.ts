import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mp4Args } from '#/ffmpeg.js'
import { isIngestableVideo, isSettled, listReleases, sidecar } from '#/scan.js'
import type { ProbedStream } from '#/types.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'lv-ingest-scan-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function touch(...parts: string[]): Promise<string> {
  const path = join(root, ...parts)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, 'x')
  return path
}

function stream(overrides: Partial<ProbedStream>): ProbedStream {
  return {
    index: 0,
    type: 'video',
    codec: 'h264',
    pixelFormat: 'yuv420p',
    channels: 0,
    language: null,
    title: '',
    isDefault: false,
    isForced: false,
    isAttachedPicture: false,
    ...overrides,
  }
}

describe('listReleases', () => {
  it('treats each folder as one release and attaches every subtitle to its only video', async () => {
    const video = await touch('Movie.2020.1080p', 'Movie.2020.1080p.mkv')
    const sub = await touch('Movie.2020.1080p', 'Subs', '2_English.srt')
    await touch('Movie.2020.1080p', 'Sample', 'movie-sample.mkv')
    await touch('Movie.2020.1080p', 'info.nfo')

    const [release] = await listReleases(root)
    expect(release!.paths).toEqual([join(root, 'Movie.2020.1080p')])
    expect(release!.files).toHaveLength(4)
    expect(release!.videos).toEqual([
      {
        path: video,
        sidecars: [
          { path: sub, language: null, label: 'English', isForced: false },
        ],
      },
    ])
  })

  it('groups loose files by video name and leaves other loose files on their own', async () => {
    const video = await touch('Show.S01E01.mkv')
    const sub = await touch('Show.S01E01.en.srt')
    const junk = await touch('readme.txt')
    await touch('.hidden-marker')

    const releases = await listReleases(root)
    expect(releases).toHaveLength(2)
    const withVideo = releases.find((r) => r.videos.length === 1)!
    expect(withVideo.paths.sort()).toEqual([video, sub].sort())
    expect(withVideo.videos[0]!.sidecars[0]!.language).toBe('en')
    expect(releases.find((r) => r.videos.length === 0)!.paths).toEqual([junk])
  })

  it('only matches subtitles by name when a folder has several videos', async () => {
    const e1 = await touch('Season 1', 'Show.S01E01.mkv')
    await touch('Season 1', 'Show.S01E02.mkv')
    const s1 = await touch('Season 1', 'Show.S01E01.eng.forced.srt')

    const [release] = await listReleases(root)
    const first = release!.videos.find((v) => v.path === e1)!
    expect(first.sidecars).toEqual([
      { path: s1, language: 'eng', label: '', isForced: true },
    ])
    expect(release!.videos.find((v) => v.path !== e1)!.sidecars).toEqual([])
  })
})

describe('isSettled', () => {
  it('waits for recent changes and partial downloads', () => {
    const release = {
      paths: ['/x'],
      files: [{ path: '/x/a.mkv', mtimeMs: 1_000 }],
      videos: [],
    }
    expect(isSettled(release, 1_500, 1_000)).toBe(false)
    expect(isSettled(release, 2_000, 1_000)).toBe(true)
    release.files.push({ path: '/x/b.mkv.part', mtimeMs: 0 })
    expect(isSettled(release, 10_000, 1_000)).toBe(false)
  })
})

describe('isIngestableVideo', () => {
  it('skips samples and non-video files', () => {
    expect(isIngestableVideo('/in/Movie.mkv')).toBe(true)
    expect(isIngestableVideo('/in/Movie.sample.mkv')).toBe(false)
    expect(isIngestableVideo('/in/Movie/Sample/clip.mkv')).toBe(false)
    expect(isIngestableVideo('/in/Movie.nfo')).toBe(false)
  })
})

describe('sidecar', () => {
  it('reads language and flags after the video name', () => {
    expect(sidecar('/in/Movie.pt-br.sdh.srt', '/in/Movie.mkv')).toEqual({
      path: '/in/Movie.pt-br.sdh.srt',
      language: 'pt-br',
      label: 'sdh',
      isForced: false,
    })
  })
})

describe('mp4Args', () => {
  it('copies browser-safe streams and drops cover art and subtitles', () => {
    const args = mp4Args('in.mkv', 'out.mp4', [
      stream({ index: 0 }),
      stream({ index: 1, type: 'audio', codec: 'aac', channels: 2 }),
      stream({ index: 2, type: 'subtitle', codec: 'subrip' }),
      stream({ index: 3, codec: 'mjpeg', isAttachedPicture: true }),
    ])!
    expect(args.join(' ')).toContain('-map 0:0 -map 0:1 ')
    expect(args.join(' ')).not.toContain('0:3')
    expect(args).toContain('-sn')
    expect(args.slice(args.indexOf('-c:v'), args.indexOf('-c:v') + 2)).toEqual([
      '-c:v',
      'copy',
    ])
    expect(args).toContain('-c:a:0')
    expect(args[args.indexOf('-c:a:0') + 1]).toBe('copy')
  })

  it('re-encodes 10-bit H.264 and surround AC-3, and tags HEVC as hvc1', () => {
    const args = mp4Args('in.mkv', 'out.mp4', [
      stream({ index: 0, pixelFormat: 'yuv420p10le' }),
      stream({ index: 1, type: 'audio', codec: 'ac3', channels: 8 }),
    ])!
    expect(args[args.indexOf('-c:v') + 1]).toBe('libx264')
    expect(args[args.indexOf('-c:a:0') + 1]).toBe('aac')
    expect(args[args.indexOf('-ac:a:0') + 1]).toBe('6')

    const hevc = mp4Args('in.mkv', 'out.mp4', [stream({ codec: 'hevc' })])!
    expect(hevc[hevc.indexOf('-tag:v') + 1]).toBe('hvc1')
  })

  it('returns null without a video stream', () => {
    expect(
      mp4Args('in.mkv', 'out.mp4', [stream({ type: 'audio', codec: 'aac' })]),
    ).toBeNull()
  })
})
