import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'

import {
  AAC_MAX_CHANNELS,
  AAC_STEREO_BITRATE,
  AAC_SURROUND_BITRATE,
  AUDIO_FRAG_DURATION_US,
  AUDIO_FRAGMENTED_MP4_MOVFLAGS,
  BROWSER_AUDIO_CODECS,
  BROWSER_H264_PIXEL_FORMATS,
  BROWSER_VIDEO_CODECS,
  FFMPEG_MAX_BUFFER_BYTES,
  FFMPEG_STDERR_TAIL_CHARS,
  FRAGMENTED_MP4_MOVFLAGS,
  H264_CRF,
  H264_KEYFRAME_EXPR,
  H264_PRESET,
  HLS_AUDIO_COPY_CODECS,
  MP4_FASTSTART_MOVFLAGS,
  TEXT_SUBTITLE_CODECS,
  VIDEO_MIN_FRAG_DURATION_US,
} from './constants.js'
import type {
  PreparedAudioTrack,
  ProbedMedia,
  ProbedStream,
} from './types.js'

const execFileAsync = promisify(execFile)

/** The fields of an audio track its HLS rendition is built from. */
type AudioRenditionSource = Pick<
  PreparedAudioTrack,
  'streamIndex' | 'codec' | 'channels'
>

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

/** Reads a media file's duration and streams with the fields the ingest tool needs. */
export async function probeMedia(
  path: string,
  signal?: AbortSignal,
): Promise<ProbedMedia> {
  const out = await run(
    'ffprobe',
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      path,
    ],
    signal,
  )
  const parsed = JSON.parse(out) as {
    format?: { duration?: string }
    streams?: RawStream[]
  }
  const duration = Number(parsed.format?.duration)
  const streams = (parsed.streams ?? []).map((s): ProbedStream => {
    const tags = lowerKeys(s.tags ?? {})
    // MKV stores stream titles in title; MP4 stores them in the udta name tag.
    const rawTitle = tags.title?.trim() || tags.name?.trim() || ''
    return {
      index: s.index,
      type: s.codec_type ?? '',
      codec: s.codec_name ?? '',
      pixelFormat: s.pix_fmt ?? '',
      channels: s.channels ?? 0,
      language: cleanLanguage(tags.language),
      title:
        s.codec_type === 'subtitle'
          ? subtitleTitleFromStream(rawTitle, s.disposition)
          : rawTitle,
      isDefault: s.disposition?.default === 1,
      isForced: s.disposition?.forced === 1,
      isAttachedPicture: s.disposition?.attached_pic === 1,
    }
  })
  return {
    durationSeconds:
      Number.isFinite(duration) && duration > 0 ? duration : null,
    streams,
  }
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

function buildMp4Args(
  src: string,
  dest: string,
  streams: ProbedStream[],
  movflags: string,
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
      '-force_key_frames',
      H264_KEYFRAME_EXPR,
    )
  }

  audio.forEach((a, i) => {
    if (BROWSER_AUDIO_CODECS.has(a.codec)) {
      args.push(`-c:a:${i}`, 'copy')
      return
    }
    const { channels, bitrate } = aacSettings(a.channels)
    args.push(
      `-c:a:${i}`,
      'aac',
      `-ac:a:${i}`,
      String(channels),
      `-b:a:${i}`,
      bitrate,
    )
  })
  // Browsers play the first audio track, so make sure it is marked default.
  if (audio.length > 0) {
    args.push('-disposition:a:0', 'default')
  }

  args.push('-movflags', movflags, '-f', 'mp4', dest)
  return args
}

/**
 * ffmpeg arguments that write the first real video stream and every audio stream to a
 * faststart progressive MP4, copying what browsers play and re-encoding the rest.
 * Subtitles, fonts, and cover art are left out. Null when the file has no video stream.
 */
export function mp4Args(
  src: string,
  dest: string,
  streams: ProbedStream[],
): string[] | null {
  return buildMp4Args(src, dest, streams, MP4_FASTSTART_MOVFLAGS)
}

/** The channel count and bitrate of an audio stream re-encoded to AAC. */
function aacSettings(sourceChannels: number): {
  channels: number
  bitrate: string
} {
  const channels = Math.min(sourceChannels || 2, AAC_MAX_CHANNELS)
  return {
    channels,
    bitrate: channels > 2 ? AAC_SURROUND_BITRATE : AAC_STEREO_BITRATE,
  }
}

/**
 * ffmpeg arguments that copy the video stream of a converted MP4 into a standalone video-only
 * fragmented MP4 for HLS playback, split at keyframes into fragments of at least 2 seconds,
 * without audio, subtitles, data, or chapter tracks. The MP4 already holds video browsers play,
 * so it is never re-encoded. Null when the file has no video stream.
 */
export function videoRenditionArgs(
  src: string,
  dest: string,
  streams: ProbedStream[],
): string[] | null {
  const video = streams.find((s) => s.type === 'video' && !s.isAttachedPicture)
  if (!video) {
    return null
  }
  const args = [
    '-nostdin',
    '-v',
    'error',
    '-y',
    '-i',
    src,
    '-map',
    `0:${video.index}`,
    '-an',
    '-sn',
    '-dn',
    '-map_chapters',
    '-1',
    '-c:v',
    'copy',
  ]
  // Safari and Chrome only take HEVC in MP4 under the hvc1 tag.
  if (video.codec === 'hevc') {
    args.push('-tag:v', 'hvc1')
  }
  args.push(
    '-movflags',
    FRAGMENTED_MP4_MOVFLAGS,
    '-min_frag_duration',
    VIDEO_MIN_FRAG_DURATION_US,
    '-f',
    'mp4',
    dest,
  )
  return args
}

/** Extracts the video stream into a standalone video-only fragmented MP4 for HLS playback. */
export async function extractVideoRendition(
  src: string,
  dest: string,
  streams: ProbedStream[],
  signal?: AbortSignal,
): Promise<void> {
  const args = videoRenditionArgs(src, dest, streams)
  if (!args) {
    throw new Error(`${src} has no video stream`)
  }
  await run('ffmpeg', args, signal)
}

/** The codec and channel count of an audio stream's HLS rendition. */
export function audioRenditionFormat(track: AudioRenditionSource): {
  codec: string
  channels: number
} {
  if (HLS_AUDIO_COPY_CODECS.has(track.codec)) {
    return { codec: track.codec, channels: track.channels }
  }
  return { codec: 'aac', channels: aacSettings(track.channels).channels }
}

/**
 * ffmpeg arguments that write a single audio stream of an MP4 into a standalone 4-second
 * fragmented MP4 audio rendition for HLS playback, without data or chapter tracks. AAC is
 * copied and anything else, such as MP3, becomes AAC.
 */
export function audioRenditionArgs(
  src: string,
  track: AudioRenditionSource,
  dest: string,
): string[] {
  const args = [
    '-nostdin',
    '-v',
    'error',
    '-y',
    '-i',
    src,
    '-map',
    `0:${track.streamIndex}`,
    '-vn',
    '-sn',
    '-dn',
    '-map_chapters',
    '-1',
  ]
  if (HLS_AUDIO_COPY_CODECS.has(track.codec)) {
    args.push('-c:a', 'copy')
  } else {
    const { channels, bitrate } = aacSettings(track.channels)
    args.push('-c:a', 'aac', '-ac', String(channels), '-b:a', bitrate)
  }
  args.push(
    '-movflags',
    AUDIO_FRAGMENTED_MP4_MOVFLAGS,
    '-frag_duration',
    AUDIO_FRAG_DURATION_US,
    '-f',
    'mp4',
    dest,
  )
  return args
}

/** Writes one audio stream of a converted MP4 as a fragmented MP4 rendition. */
export async function extractAudioRendition(
  src: string,
  track: AudioRenditionSource,
  dest: string,
  signal?: AbortSignal,
): Promise<void> {
  await run('ffmpeg', audioRenditionArgs(src, track, dest), signal)
}

/**
 * Normalizes a probed language tag to canonical BCP-47, returning empty string when the tag is
 * missing, undetermined, or invalid so AddMediaFile never rejects unusual container metadata.
 */
export function sanitizeAudioLanguage(
  language: string | null | undefined,
): string {
  const trimmed = language?.trim()
  if (!trimmed) {
    return ''
  }
  try {
    const locale = new Intl.Locale(trimmed)
    return locale.language === 'und' ? '' : locale.toString()
  } catch {
    return ''
  }
}

/** Builds AddMediaFile audio track metadata from a probed converted MP4, preserving source titles. */
export function extractAudioTracks(
  media: ProbedMedia,
  sourceMedia?: ProbedMedia,
): PreparedAudioTrack[] {
  const sourceAudio =
    sourceMedia?.streams.filter((s) => s.type === 'audio') ?? []
  return media.streams
    .filter((s) => s.type === 'audio')
    .map((s, i) => ({
      streamIndex: s.index,
      language: sanitizeAudioLanguage(s.language ?? sourceAudio[i]?.language),
      label: s.title || sourceAudio[i]?.title || '',
      codec: s.codec,
      channels: s.channels > 0 ? s.channels : 2,
      isDefault: s.isDefault,
    }))
}

/**
 * Converts a media file to a browser-playable MP4, reporting percent done when the duration
 * is known. Throws when it has no video stream.
 */
export async function convertToMp4(
  src: string,
  dest: string,
  media: ProbedMedia,
  options: { signal?: AbortSignal; onPercent?: (percent: number) => void } = {},
): Promise<void> {
  const args = mp4Args(src, dest, media.streams)
  if (!args) {
    throw new Error(`${src} has no video stream`)
  }
  // Machine-readable progress goes to stdout as key=value lines.
  const withProgress = ['-progress', 'pipe:1', '-nostats', ...args]
  await new Promise<void>((resolve, reject) => {
    const child = spawn('ffmpeg', withProgress, {
      signal: options.signal,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    let pending = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      pending += chunk
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) {
        const percent = progressPercent(line, media.durationSeconds)
        if (percent !== null) options.onPercent?.(percent)
      }
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-FFMPEG_STDERR_TAIL_CHARS)
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else
        reject(new Error(`ffmpeg exited with code ${code}: ${stderr.trim()}`))
    })
  })
}

/** Percent done from one ffmpeg progress line, or null when the line says nothing about it. */
export function progressPercent(
  line: string,
  durationSeconds: number | null,
): number | null {
  if (line.trim() === 'progress=end') return 100
  const match = /^out_time_us=(\d+)$/.exec(line.trim())
  if (!match || !durationSeconds) return null
  const percent = (Number(match[1]) / 1e6 / durationSeconds) * 100
  return Math.min(100, Math.max(0, percent))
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

function appendQualifier(title: string, qualifier: string): string {
  return title ? `${title} (${qualifier})` : qualifier
}

/**
 * Derives a subtitle track title from the stream title tag and Matroska/MP4 disposition flags
 * so CC, Audio Description, and Commentary tracks keep their distinction when untitled.
 */
export function subtitleTitleFromStream(
  rawTitle: string | undefined,
  disposition: Record<string, number> | undefined,
): string {
  let title = rawTitle?.trim() ?? ''
  if (!disposition) {
    return title
  }
  if (
    (disposition.hearing_impaired === 1 || disposition.captions === 1) &&
    !/\b(sdh|cc|hi|captions?|hearing[- ]impaired)\b/i.test(title)
  ) {
    title = appendQualifier(title, 'CC')
  }
  if (
    disposition.descriptions === 1 &&
    !/\b(ad|audio description|descriptions?)\b/i.test(title)
  ) {
    title = appendQualifier(title, 'Audio Description')
  }
  if (disposition.comment === 1 && !/\bcommentary\b/i.test(title)) {
    title = appendQualifier(title, 'Commentary')
  }
  return title
}
