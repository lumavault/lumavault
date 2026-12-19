import { subtitleTitleFromStream } from '#/ffmpeg.js'
import { describe, expect, it } from 'vitest'

describe('subtitleTitleFromStream', () => {
  it('derives CC, Audio Description, and Commentary from dispositions when untitled', () => {
    expect(subtitleTitleFromStream('', { hearing_impaired: 1 })).toBe('CC')
    expect(
      subtitleTitleFromStream('', { hearing_impaired: 1, captions: 1 }),
    ).toBe('CC')
    expect(subtitleTitleFromStream('', { captions: 1 })).toBe('CC')
    expect(subtitleTitleFromStream('', { descriptions: 1 })).toBe(
      'Audio Description',
    )
    expect(subtitleTitleFromStream('', { comment: 1 })).toBe('Commentary')
    expect(subtitleTitleFromStream('', { default: 1, forced: 1 })).toBe('')
  })

  it('appends disposition qualifiers without duplicating existing title labels', () => {
    expect(subtitleTitleFromStream('English', { hearing_impaired: 1 })).toBe(
      'English (CC)',
    )
    expect(
      subtitleTitleFromStream('English (SDH)', { hearing_impaired: 1 }),
    ).toBe('English (SDH)')
    expect(subtitleTitleFromStream('English CC', { captions: 1 })).toBe(
      'English CC',
    )
    expect(subtitleTitleFromStream('Director Commentary', { comment: 1 })).toBe(
      'Director Commentary',
    )
  })
})

import {
  AUDIO_FRAG_DURATION_US,
  AUDIO_FRAGMENTED_MP4_MOVFLAGS,
  FRAGMENTED_MP4_MOVFLAGS,
  H264_KEYFRAME_EXPR,
  MP4_FASTSTART_MOVFLAGS,
  VIDEO_MIN_FRAG_DURATION_US,
} from '#/constants.js'
import {
  audioRenditionArgs,
  audioRenditionFormat,
  extractAudioTracks,
  mp4Args,
  sanitizeAudioLanguage,
  videoRenditionArgs,
} from '#/ffmpeg.js'
import type { ProbedMedia, ProbedStream } from '#/types.js'

function stream(overrides: Partial<ProbedStream>): ProbedStream {
  return {
    index: 0,
    type: 'audio',
    codec: 'aac',
    pixelFormat: '',
    channels: 2,
    language: null,
    title: '',
    isDefault: false,
    isForced: false,
    isAttachedPicture: false,
    ...overrides,
  }
}

describe('mp4Args', () => {
  it('uses faststart for single-audio videos', () => {
    const args = mp4Args('in.mkv', 'out.mp4', [
      stream({ index: 0, type: 'video', codec: 'h264', pixelFormat: 'yuv420p' }),
      stream({ index: 1, type: 'audio', codec: 'aac' }),
    ])
    expect(args).not.toBeNull()
    const movflagsIndex = args!.indexOf('-movflags')
    expect(args![movflagsIndex + 1]).toBe(MP4_FASTSTART_MOVFLAGS)
  })

  it('keeps faststart progressive MP4 even when >= 2 audio streams are kept', () => {
    const args = mp4Args('in.mkv', 'out.mp4', [
      stream({ index: 0, type: 'video', codec: 'h264', pixelFormat: 'yuv420p' }),
      stream({ index: 1, type: 'audio', codec: 'aac', language: 'eng' }),
      stream({ index: 2, type: 'audio', codec: 'ac3', language: 'jpn', channels: 6 }),
    ])
    expect(args).not.toBeNull()
    const movflagsIndex = args!.indexOf('-movflags')
    expect(args![movflagsIndex + 1]).toBe(MP4_FASTSTART_MOVFLAGS)
  })

  it('forces a keyframe every 2 seconds when it re-encodes video', () => {
    const args = mp4Args('in.mkv', 'out.mp4', [
      stream({ index: 0, type: 'video', codec: 'mpeg4', pixelFormat: 'yuv420p' }),
      stream({ index: 1, type: 'audio', codec: 'aac' }),
    ])
    expect(args![args!.indexOf('-c:v') + 1]).toBe('libx264')
    expect(args![args!.indexOf('-force_key_frames') + 1]).toBe(H264_KEYFRAME_EXPR)
  })

  it('copies video browsers play without forcing keyframes', () => {
    const args = mp4Args('in.mkv', 'out.mp4', [
      stream({ index: 0, type: 'video', codec: 'h264', pixelFormat: 'yuv420p' }),
    ])
    expect(args![args!.indexOf('-c:v') + 1]).toBe('copy')
    expect(args).not.toContain('-force_key_frames')
  })
})

describe('videoRenditionArgs', () => {
  it('writes a clean video-only fMP4 stripping audio, subtitles, data, and chapters', () => {
    const args = videoRenditionArgs('source.mp4', 'video.mp4', [
      stream({ index: 0, type: 'video', codec: 'h264', pixelFormat: 'yuv420p' }),
      stream({ index: 1, type: 'audio', codec: 'aac', language: 'tur' }),
      stream({ index: 2, type: 'audio', codec: 'aac', language: 'eng' }),
    ])
    expect(args).toEqual([
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-i',
      'source.mp4',
      '-map',
      '0:0',
      '-an',
      '-sn',
      '-dn',
      '-map_chapters',
      '-1',
      '-c:v',
      'copy',
      '-movflags',
      FRAGMENTED_MP4_MOVFLAGS,
      '-min_frag_duration',
      VIDEO_MIN_FRAG_DURATION_US,
      '-f',
      'mp4',
      'video.mp4',
    ])
  })

  it('adds hvc1 tag when copying HEVC video into video-only fMP4', () => {
    const args = videoRenditionArgs('source.mp4', 'video.mp4', [
      stream({ index: 0, type: 'video', codec: 'hevc' }),
      stream({ index: 1, type: 'audio', codec: 'aac' }),
    ])
    expect(args).not.toBeNull()
    expect(args![args!.indexOf('-c:v') + 1]).toBe('copy')
    expect(args![args!.indexOf('-tag:v') + 1]).toBe('hvc1')
    expect(args).toContain('-an')
    expect(args).toContain('-sn')
    expect(args).toContain('-dn')
    expect(args![args!.indexOf('-map_chapters') + 1]).toBe('-1')
    expect(args![args!.indexOf('-movflags') + 1]).toBe(FRAGMENTED_MP4_MOVFLAGS)
  })

  it('returns null when there is no video stream', () => {
    expect(
      videoRenditionArgs('audio-only.mp4', 'out.mp4', [
        stream({ index: 0, type: 'audio', codec: 'aac' }),
      ]),
    ).toBeNull()
  })
})

describe('audioRenditionArgs', () => {
  it('copies one AAC stream into a 4-second fragmented MP4 with no chapters or data streams', () => {
    expect(
      audioRenditionArgs(
        'movie.mp4',
        { streamIndex: 2, codec: 'aac', channels: 2 },
        'movie.audio.2.mp4',
      ),
    ).toEqual([
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-i',
      'movie.mp4',
      '-map',
      '0:2',
      '-vn',
      '-sn',
      '-dn',
      '-map_chapters',
      '-1',
      '-c:a',
      'copy',
      '-movflags',
      AUDIO_FRAGMENTED_MP4_MOVFLAGS,
      '-frag_duration',
      AUDIO_FRAG_DURATION_US,
      '-f',
      'mp4',
      'movie.audio.2.mp4',
    ])
  })

  it('turns MP3 into AAC', () => {
    const args = audioRenditionArgs(
      'movie.mp4',
      { streamIndex: 1, codec: 'mp3', channels: 2 },
      'movie.audio.1.mp4',
    )
    expect(args.slice(args.indexOf('-c:a'), args.indexOf('-movflags'))).toEqual([
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-b:a',
      '192k',
    ])
    expect(audioRenditionFormat({ streamIndex: 1, codec: 'mp3', channels: 2 })).toEqual({
      codec: 'aac',
      channels: 2,
    })
    expect(audioRenditionFormat({ streamIndex: 1, codec: 'aac', channels: 6 })).toEqual({
      codec: 'aac',
      channels: 6,
    })
  })
})

describe('sanitizeAudioLanguage', () => {
  it('normalizes valid BCP-47 and ISO 639-2 tags', () => {
    expect(sanitizeAudioLanguage('en')).toBe('en')
    expect(sanitizeAudioLanguage('eng')).toBe('en')
    expect(sanitizeAudioLanguage('jpn')).toBe('ja')
    expect(sanitizeAudioLanguage('en-US')).toBe('en-US')
  })

  it('drops missing, undetermined, and unrecognized tags to empty string', () => {
    expect(sanitizeAudioLanguage(null)).toBe('')
    expect(sanitizeAudioLanguage(undefined)).toBe('')
    expect(sanitizeAudioLanguage('')).toBe('')
    expect(sanitizeAudioLanguage('und')).toBe('')
    expect(sanitizeAudioLanguage('UND')).toBe('')
    expect(sanitizeAudioLanguage('invalid_tag')).toBe('')
    expect(sanitizeAudioLanguage('???')).toBe('')
    expect(sanitizeAudioLanguage('123')).toBe('')
  })
})

describe('extractAudioTracks', () => {
  it('extracts audio streams with sanitized languages and ignores non-audio streams', () => {
    const media: ProbedMedia = {
      durationSeconds: 120,
      streams: [
        stream({ index: 0, type: 'video', codec: 'h264', pixelFormat: 'yuv420p' }),
        stream({
          index: 1,
          type: 'audio',
          codec: 'aac',
          channels: 2,
          language: 'eng',
          title: 'English',
          isDefault: true,
        }),
        stream({
          index: 2,
          type: 'audio',
          codec: 'aac',
          channels: 6,
          language: 'bad_lang_tag',
          title: 'Director Commentary',
          isDefault: false,
        }),
        stream({ index: 3, type: 'subtitle', codec: 'mov_text', language: 'eng' }),
      ],
    }

    expect(extractAudioTracks(media)).toEqual([
      {
        streamIndex: 1,
        language: 'en',
        label: 'English',
        codec: 'aac',
        channels: 2,
        isDefault: true,
      },
      {
        streamIndex: 2,
        language: '',
        label: 'Director Commentary',
        codec: 'aac',
        channels: 6,
        isDefault: false,
      },
    ])
  })
})
