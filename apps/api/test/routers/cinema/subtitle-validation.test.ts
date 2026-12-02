import {
  isValidWebVtt,
  isWebVttMimeType,
  normalizeSubtitleLanguage,
} from '#/routers/cinema/subtitle-validation.js'
import { describe, expect, it } from 'vitest'

const encoder = new TextEncoder()

describe('isWebVttMimeType', () => {
  it('accepts text/vtt with optional UTF-8 charset parameter', () => {
    expect(isWebVttMimeType('text/vtt')).toBe(true)
    expect(isWebVttMimeType('TEXT/VTT')).toBe(true)
    expect(isWebVttMimeType('text/vtt; charset=utf-8')).toBe(true)
    expect(isWebVttMimeType('text/vtt; charset="UTF-8"')).toBe(true)
    expect(isWebVttMimeType(' text/vtt ; charset=utf8 ')).toBe(true)
  })

  it('rejects empty, non-VTT, and unexpected MIME types', () => {
    expect(isWebVttMimeType('')).toBe(false)
    expect(isWebVttMimeType('application/octet-stream')).toBe(false)
    expect(isWebVttMimeType('text/html')).toBe(false)
    expect(isWebVttMimeType('text/plain')).toBe(false)
    expect(isWebVttMimeType('text/vtt; charset=latin1')).toBe(false)
    expect(isWebVttMimeType('text/vtt; foo=bar')).toBe(false)
  })
})

describe('isValidWebVtt', () => {
  it('accepts valid UTF-8 WebVTT headers with optional BOM and header text', () => {
    expect(isValidWebVtt(encoder.encode('WEBVTT'))).toBe(true)
    expect(
      isValidWebVtt(
        encoder.encode('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n'),
      ),
    ).toBe(true)
    expect(isValidWebVtt(encoder.encode('WEBVTT\r\n\r\n'))).toBe(true)
    expect(isValidWebVtt(encoder.encode('WEBVTT - English\n'))).toBe(true)
    expect(isValidWebVtt(encoder.encode('WEBVTT\tnotes\n'))).toBe(true)

    const withBom = new Uint8Array([
      0xef,
      0xbb,
      0xbf,
      ...encoder.encode('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nBonjour\n'),
    ])
    expect(isValidWebVtt(withBom)).toBe(true)
  })

  it('rejects empty buffers, invalid UTF-8, NUL bytes, SRT, and bad headers', () => {
    expect(isValidWebVtt(new Uint8Array(0))).toBe(false)
    expect(isValidWebVtt(encoder.encode('WEBVTTX\n'))).toBe(false)
    expect(isValidWebVtt(encoder.encode('webvtt\n'))).toBe(false)
    expect(
      isValidWebVtt(encoder.encode('1\n00:00:01,000 --> 00:00:02,000\nHi\n')),
    ).toBe(false)
    expect(isValidWebVtt(encoder.encode('WEBVTT\n\u0000'))).toBe(false)
    expect(
      isValidWebVtt(
        new Uint8Array([...encoder.encode('WEBVTT\n'), 0xff, 0xfe]),
      ),
    ).toBe(false)
  })
})

describe('normalizeSubtitleLanguage', () => {
  it('normalizes BCP-47 and ISO 639-2/B and 639-2/T codes', () => {
    expect(normalizeSubtitleLanguage('en')).toEqual({
      ok: true,
      language: 'en',
    })
    expect(normalizeSubtitleLanguage('eng')).toEqual({
      ok: true,
      language: 'en',
    })
    expect(normalizeSubtitleLanguage('fre')).toEqual({
      ok: true,
      language: 'fr',
    })
    expect(normalizeSubtitleLanguage('fra')).toEqual({
      ok: true,
      language: 'fr',
    })
    expect(normalizeSubtitleLanguage('ger')).toEqual({
      ok: true,
      language: 'de',
    })
    expect(normalizeSubtitleLanguage('chi')).toEqual({
      ok: true,
      language: 'zh',
    })
    expect(normalizeSubtitleLanguage('dut')).toEqual({
      ok: true,
      language: 'nl',
    })
    expect(normalizeSubtitleLanguage('cze')).toEqual({
      ok: true,
      language: 'cs',
    })
    expect(normalizeSubtitleLanguage('pt_br')).toEqual({
      ok: true,
      language: 'pt-BR',
    })
    expect(normalizeSubtitleLanguage('zh-hans')).toEqual({
      ok: true,
      language: 'zh-Hans',
    })
    expect(normalizeSubtitleLanguage('es-419')).toEqual({
      ok: true,
      language: 'es-419',
    })
  })

  it('treats empty strings and und as unset', () => {
    expect(normalizeSubtitleLanguage('')).toEqual({ ok: true, language: null })
    expect(normalizeSubtitleLanguage('   ')).toEqual({
      ok: true,
      language: null,
    })
    expect(normalizeSubtitleLanguage('und')).toEqual({
      ok: true,
      language: null,
    })
    expect(normalizeSubtitleLanguage('UND')).toEqual({
      ok: true,
      language: null,
    })
  })

  it('rejects unknown or malformed language tags', () => {
    expect(normalizeSubtitleLanguage('zzz')).toEqual({ ok: false })
    expect(normalizeSubtitleLanguage('the')).toEqual({ ok: false })
    expect(normalizeSubtitleLanguage('123')).toEqual({ ok: false })
    expect(normalizeSubtitleLanguage('not a language')).toEqual({ ok: false })
    expect(normalizeSubtitleLanguage('en-u-ca-gregory')).toEqual({ ok: false })
  })
})
