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

import { FRAGMENTED_MP4_MOVFLAGS } from '#/constants.js'
import {
  audioRenditionArgs,
  extractAudioTracks,
  mp4Args,
  remuxFmp4Args,
  sanitizeAudioLanguage,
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
    expect(args![movflagsIndex + 1]).toBe('+faststart')
  })

  it('uses fragmented MP4 movflags when >= 2 audio streams are kept', () => {
    const args = mp4Args('in.mkv', 'out.mp4', [
      stream({ index: 0, type: 'video', codec: 'h264', pixelFormat: 'yuv420p' }),
      stream({ index: 1, type: 'audio', codec: 'aac', language: 'eng' }),
      stream({ index: 2, type: 'audio', codec: 'ac3', language: 'jpn', channels: 6 }),
    ])
    expect(args).not.toBeNull()
    const movflagsIndex = args!.indexOf('-movflags')
    expect(args![movflagsIndex + 1]).toBe(FRAGMENTED_MP4_MOVFLAGS)
  })
})

describe('remuxFmp4Args', () => {
  it('copies browser-playable video and audio streams into a fragmented MP4', () => {
    const args = remuxFmp4Args('source.mp4', 'remuxed.mp4', [
      stream({ index: 0, type: 'video', codec: 'h264', pixelFormat: 'yuv420p' }),
      stream({ index: 1, type: 'audio', codec: 'aac', language: 'tur' }),
      stream({ index: 2, type: 'audio', codec: 'aac', language: 'eng' }),
    ])
    expect(args).not.toBeNull()
    expect(args).toContain('-c:v')
    expect(args![args!.indexOf('-c:v') + 1]).toBe('copy')
    expect(args![args!.indexOf('-c:a:0') + 1]).toBe('copy')
    expect(args![args!.indexOf('-c:a:1') + 1]).toBe('copy')
    expect(args![args!.indexOf('-movflags') + 1]).toBe(FRAGMENTED_MP4_MOVFLAGS)
  })

  it('re-encodes non-browser audio streams while still producing a fragmented MP4', () => {
    const args = remuxFmp4Args('source.mp4', 'remuxed.mp4', [
      stream({ index: 0, type: 'video', codec: 'hevc' }),
      stream({ index: 1, type: 'audio', codec: 'ac3', channels: 6 }),
    ])
    expect(args).not.toBeNull()
    expect(args![args!.indexOf('-c:v') + 1]).toBe('copy')
    expect(args![args!.indexOf('-tag:v') + 1]).toBe('hvc1')
    expect(args![args!.indexOf('-c:a:0') + 1]).toBe('aac')
    expect(args![args!.indexOf('-movflags') + 1]).toBe(FRAGMENTED_MP4_MOVFLAGS)
  })

  it('returns null when there is no video stream', () => {
    expect(
      remuxFmp4Args('audio-only.mp4', 'out.mp4', [
        stream({ index: 0, type: 'audio', codec: 'aac' }),
      ]),
    ).toBeNull()
  })
})

describe('audioRenditionArgs', () => {
  it('copies one audio stream into a fragmented MP4', () => {
    expect(audioRenditionArgs('movie.mp4', 2, 'movie.audio.2.mp4')).toEqual([
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-i',
      'movie.mp4',
      '-map',
      '0:2',
      '-vn',
      '-c:a',
      'copy',
      '-f',
      'mp4',
      '-movflags',
      FRAGMENTED_MP4_MOVFLAGS,
      'movie.audio.2.mp4',
    ])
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
