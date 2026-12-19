import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { probeMedia } from '#/ffmpeg.js'
import { ingestVideo } from '#/ingest.js'
import type { Library, PreparedAudioTrack } from '#/types.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

function hasFFmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

interface AddedVideo {
  audioTracks: PreparedAudioTrack[]
  hlsVideoPath?: string
}

/** A library that records what addVideo was given, checking the files while they exist. */
function recordingLibrary(added: AddedVideo[]): Library {
  return {
    checkSuperAdmin: () => Promise.resolve('admin@example.com'),
    addVideo: async (_path, _filename, options = {}) => {
      const audioTracks = options.audioTracks ?? []
      for (const track of audioTracks) {
        const rendition = await probeMedia(track.renditionPath!)
        expect(rendition.streams.map((s) => s.codec)).toEqual(['aac'])
      }
      const video = await probeMedia(options.hlsVideoPath!)
      expect(video.streams.map((s) => s.type)).toEqual(['video'])
      added.push({ audioTracks, hlsVideoPath: options.hlsVideoPath })
      return 'media-file-1'
    },
    hasMediaFile: () => Promise.resolve(true),
    addSubtitle: () => Promise.resolve('subtitle-1'),
  }
}

// Runs the real ffmpeg, which CI installs for the downloader's tests too.
describe.skipIf(!hasFFmpeg())('ingestVideo', { timeout: 30_000 }, () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'lv-ingest-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('adds HLS pieces for a single-audio video, turning MP3 into AAC', async () => {
    const src = join(dir, 'movie.mkv')
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=1:size=64x48:rate=10',
      '-f',
      'lavfi',
      '-i',
      'sine=duration=1',
      '-c:v',
      'mpeg4',
      '-c:a',
      'libmp3lame',
      '-metadata:s:a:0',
      'language=eng',
      src,
    ])
    const workDir = join(dir, 'work')
    await mkdir(workDir)
    const added: AddedVideo[] = []

    const id = await ingestVideo(
      recordingLibrary(added),
      { path: src, sidecars: [] },
      { workDir, subtitleDir: join(dir, 'subtitles') },
    )

    expect(id).toBe('media-file-1')
    expect(added).toHaveLength(1)
    expect(added[0]!.hlsVideoPath).toBe(join(workDir, 'movie.video.mp4'))
    expect(added[0]!.audioTracks).toMatchObject([
      {
        streamIndex: 1,
        language: 'en',
        codec: 'aac',
        channels: 1,
        renditionPath: join(workDir, 'movie.audio.1.mp4'),
      },
    ])
  })
})
