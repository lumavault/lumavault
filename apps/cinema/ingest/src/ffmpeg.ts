import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import {
  AAC_MAX_CHANNELS,
  AAC_STEREO_BITRATE,
  AAC_SURROUND_BITRATE,
  BROWSER_AUDIO_CODECS,
  BROWSER_H264_PIXEL_FORMATS,
  BROWSER_VIDEO_CODECS,
  FFMPEG_MAX_BUFFER_BYTES,
  H264_CRF,
  H264_PRESET,
  TEXT_SUBTITLE_CODECS,
} from './constants.js'
import type { ProbedStream } from './types.js'

const execFileAsync = promisify(execFile)

interface RawStream {
  index: number
  codec_type?: string
  codec_name?: string
  pix_fmt?: string
  channels?: number
  tags?: Record<string, string>
  disposition?: Record<string, number>
}

async function run(
  cmd: string,
  args: string[],
  signal?: AbortSignal,
): Promise<string> {
  const { stdout } = await execFileAsync(cmd, args, {
    maxBuffer: FFMPEG_MAX_BUFFER_BYTES,
    signal,
  })
  return stdout
}

/** Lists a media file's streams with the fields the ingest worker needs. */
export async function probeStreams(
  path: string,
  signal?: AbortSignal,
): Promise<ProbedStream[]> {
  const out = await run(
    'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_streams', path],
    signal,
  )
  const parsed = JSON.parse(out) as { streams?: RawStream[] }
  return (parsed.streams ?? []).map((s) => {
    const tags = lowerKeys(s.tags ?? {})
    return {
      index: s.index,
      type: s.codec_type ?? '',
      codec: s.codec_name ?? '',
      pixelFormat: s.pix_fmt ?? '',
      channels: s.channels ?? 0,
      language: cleanLanguage(tags.language),
      title: tags.title?.trim() ?? '',
      isDefault: s.disposition?.default === 1,
      isForced: s.disposition?.forced === 1,
      isAttachedPicture: s.disposition?.attached_pic === 1,
    }
  })
}

/** Whether a probed video stream plays in browsers when copied into MP4 unchanged. */
export function canCopyVideo(stream: ProbedStream): boolean {
  if (!BROWSER_VIDEO_CODECS.has(stream.codec)) {
    return false
  }
  return (
    stream.codec !== 'h264' ||
    BROWSER_H264_PIXEL_FORMATS.has(stream.pixelFormat)
  )
}

/** Whether a subtitle stream can become WebVTT without OCR. */
export function isTextSubtitle(stream: ProbedStream): boolean {
  return stream.type === 'subtitle' && TEXT_SUBTITLE_CODECS.has(stream.codec)
}

/**
 * ffmpeg arguments that write the first real video stream and every audio stream to a
 * faststart MP4, copying what browsers play and re-encoding the rest. Subtitles, fonts, and
 * cover art are left out. Null when the file has no video stream.
 */
export function mp4Args(
  src: string,
  dest: string,
  streams: ProbedStream[],
): string[] | null {
  const video = streams.find((s) => s.type === 'video' && !s.isAttachedPicture)
  if (!video) {
    return null
  }
  const audio = streams.filter((s) => s.type === 'audio')

  const args = ['-nostdin', '-v', 'error', '-y', '-i', src]
  args.push('-map', `0:${video.index}`)
  for (const a of audio) {
    args.push('-map', `0:${a.index}`)
  }
  args.push('-map_chapters', '0', '-sn', '-dn')

  if (canCopyVideo(video)) {
    args.push('-c:v', 'copy')
    // Safari and Chrome only take HEVC in MP4 under the hvc1 tag.
    if (video.codec === 'hevc') {
      args.push('-tag:v', 'hvc1')
    }
  } else {
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      H264_PRESET,
      '-crf',
      H264_CRF,
      '-pix_fmt',
      'yuv420p',
    )
  }

  audio.forEach((a, i) => {
    if (BROWSER_AUDIO_CODECS.has(a.codec)) {
      args.push(`-c:a:${i}`, 'copy')
      return
    }
    const channels = Math.min(a.channels || 2, AAC_MAX_CHANNELS)
    args.push(
      `-c:a:${i}`,
      'aac',
      `-ac:a:${i}`,
      String(channels),
      `-b:a:${i}`,
      channels > 2 ? AAC_SURROUND_BITRATE : AAC_STEREO_BITRATE,
    )
  })
  // Browsers play the first audio track, so make sure it is marked default.
  if (audio.length > 0) {
    args.push('-disposition:a:0', 'default')
  }

  args.push('-movflags', '+faststart', '-f', 'mp4', dest)
  return args
}

/** Converts a media file to a browser-playable MP4. Throws when it has no video stream. */
export async function convertToMp4(
  src: string,
  dest: string,
  streams: ProbedStream[],
  signal?: AbortSignal,
): Promise<void> {
  const args = mp4Args(src, dest, streams)
  if (!args) {
    throw new Error(`${src} has no video stream`)
  }
  await run('ffmpeg', args, signal)
}

/** Writes one stream of a media file, or a whole subtitle file when index is null, as WebVTT. */
export async function writeWebVtt(
  src: string,
  streamIndex: number | null,
  dest: string,
  signal?: AbortSignal,
): Promise<void> {
  const map = streamIndex === null ? '0:s:0' : `0:${streamIndex}`
  await run(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-i',
      src,
      '-map',
      map,
      '-c:s',
      'webvtt',
      '-f',
      'webvtt',
      dest,
    ],
    signal,
  )
}

function lowerKeys(tags: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(tags).map(([k, v]) => [k.toLowerCase(), v]),
  )
}

// ffmpeg reports und for an unknown language.
function cleanLanguage(language: string | undefined): string | null {
  const value = language?.trim().toLowerCase()
  return value && value !== 'und' ? value : null
}
