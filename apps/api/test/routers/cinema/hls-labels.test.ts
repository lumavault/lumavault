import {
  canonicalHlsLanguage,
  formatHlsAudioTrackName,
  formatHlsAudioTrackNames,
} from '#/routers/cinema/hls-labels.js'
import { describe, expect, it } from 'vitest'

describe('HLS audio track label normalization', () => {
  it('canonicalizes language codes for HLS LANGUAGE attributes', () => {
    expect(canonicalHlsLanguage('eng')).toBe('en')
    expect(canonicalHlsLanguage('pt_br')).toBe('pt-BR')
    expect(canonicalHlsLanguage('es_419')).toBe('es-419')
    expect(canonicalHlsLanguage('und')).toBe('und')
    expect(canonicalHlsLanguage('')).toBe('und')
    expect(canonicalHlsLanguage(null)).toBe('und')
  })

  it('normalizes raw audio track labels and drops codec/bitrate noise', () => {
    expect(
      formatHlsAudioTrackName(
        { language: 'en', label: 'Surround 5.1', channels: 6, streamIndex: 0 },
        0,
      ),
    ).toBe('English (5.1)')
    expect(
      formatHlsAudioTrackName(
        {
          language: 'ja',
          label: 'Japanese DDP 2.0',
          channels: 2,
          streamIndex: 1,
        },
        1,
      ),
    ).toBe('Japanese (Stereo)')
    expect(
      formatHlsAudioTrackName(
        {
          language: 'en',
          label: "Director's Commentary",
          channels: 2,
          streamIndex: 2,
        },
        2,
      ),
    ).toBe('English (Commentary, Stereo)')
    expect(
      formatHlsAudioTrackName(
        {
          language: 'es-419',
          label: 'Español (Latinoamérica)',
          channels: 6,
          streamIndex: 3,
        },
        3,
      ),
    ).toBe('Spanish (Latin America, 5.1)')
  })

  it('numbers duplicate normalized names to keep HLS NAME values unique', () => {
    expect(
      formatHlsAudioTrackNames([
        { language: 'en', label: 'Surround 5.1', channels: 6, streamIndex: 0 },
        { language: 'en', label: 'DDP 5.1', channels: 6, streamIndex: 1 },
        { language: 'fr', label: 'French', channels: 2, streamIndex: 2 },
      ]),
    ).toEqual(['English (5.1) (1)', 'English (5.1) (2)', 'French (Stereo)'])
  })
})
