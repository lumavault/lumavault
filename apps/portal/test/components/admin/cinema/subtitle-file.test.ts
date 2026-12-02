import {
  convertSrtToWebVtt,
  decodeSubtitleBytes,
  inferSubtitleMetadata,
  prepareSubtitleUpload,
} from '#/components/admin/cinema/subtitle-file'
import { describe, expect, it } from 'vitest'

describe('convertSrtToWebVtt', () => {
  it('converts comma and short timestamps, BOM, CRLF, multi-line cues, ASS overrides, and coordinates', () => {
    const srt =
      '\uFEFF1\r\n' +
      '0:00:01,5 --> 0:00:03,25 X1:0 X2:720 Y1:0 Y2:480\r\n' +
      '{\\an8}<i>Tom & Jerry</i>\r\n' +
      'x < 5 and y > 2\r\n' +
      '\r\n' +
      '2\r\n' +
      '00:01:02,050 --> 00:01:05,500\r\n' +
      'Arrow a --> b<br/>Next line\r\n'

    expect(convertSrtToWebVtt(srt)).toBe(
      'WEBVTT\n\n' +
        '00:00:01.500 --> 00:00:03.250\n' +
        'Tom &amp; Jerry\n' +
        'x &lt; 5 and y &gt; 2\n\n' +
        '00:01:02.050 --> 00:01:05.500\n' +
        'Arrow a --&gt; b\n' +
        'Next line\n',
    )
  })

  it('throws when no valid cues exist', () => {
    expect(() =>
      convertSrtToWebVtt('just random text\n\nstill nothing'),
    ).toThrow(/No valid subtitle cues/)
  })
})

describe('decodeSubtitleBytes and prepareSubtitleUpload', () => {
  it('falls back to Windows-1252 when SRT bytes are not valid UTF-8', async () => {
    // "¿Cómo?" in Windows-1252: 0xBF 'C' 0xF3 'm' 'o' '?'
    const header = new TextEncoder().encode(
      '1\n00:00:01,000 --> 00:00:02,000\n',
    )
    const latin = new Uint8Array([0xbf, 0x43, 0xf3, 0x6d, 0x6f, 0x3f, 0x0a])
    const combined = new Uint8Array(header.length + latin.length)
    combined.set(header)
    combined.set(latin, header.length)

    expect(decodeSubtitleBytes(combined)).toContain('¿Cómo?')

    const file = new File([combined], 'Movie.es.srt', { type: '' })
    const prepared = await prepareSubtitleUpload(file)
    expect(prepared.filename).toBe('Movie.es.vtt')
    const out = new TextDecoder().decode(prepared.bytes)
    expect(out).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n¿Cómo?\n')
    expect(prepared.bytes.byteLength).toBeGreaterThan(file.size)
  })

  it('rejects empty files and non-WEBVTT .vtt files', async () => {
    const empty = new File([], 'empty.vtt', { type: '' })
    await expect(prepareSubtitleUpload(empty)).rejects.toThrow(/empty/i)

    const badVtt = new File(['not webvtt'], 'bad.vtt', { type: 'text/vtt' })
    await expect(prepareSubtitleUpload(badVtt)).rejects.toThrow(/WEBVTT/)
  })
})

describe('inferSubtitleMetadata', () => {
  it('parses trailing language and flag tokens right-to-left without misreading title words', () => {
    expect(inferSubtitleMetadata('The.Bear.S01E02.en.forced.srt')).toEqual({
      language: 'en',
      label: 'English (Forced)',
      isDefault: false,
      isForced: true,
    })
    expect(inferSubtitleMetadata('Dune.Part.One.2021.pt-BR.sdh.vtt')).toEqual({
      language: 'pt-BR',
      label: 'Brazilian Portuguese (SDH)',
      isDefault: false,
      isForced: false,
    })
    expect(inferSubtitleMetadata('Movie.eng.default.srt')).toEqual({
      language: 'en',
      label: 'English',
      isDefault: true,
      isForced: false,
    })
    // Title words like "The" or "One" are not mistaken for languages.
    expect(inferSubtitleMetadata('The.One.2020.srt')).toEqual({
      language: '',
      label: '',
      isDefault: false,
      isForced: false,
    })
  })
})
