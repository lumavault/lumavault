import {
  canonicalHlsLanguage,
  formatHlsAudioTrackName,
  formatHlsAudioTrackNames,
  formatHlsSubtitleTracks,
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

describe('HLS subtitle track names', () => {
  const track = (label: string, language: string | null, isForced = false) => ({
    label,
    language,
    isForced,
  })

  it('names tracks by language, drops raw labels and guesses untagged languages', () => {
    expect(
      formatHlsSubtitleTracks([
        track('SubRip', 'eng'),
        track('Français', null),
        track('Deutsch [Forced]', null),
        track('Signs & Songs', 'en'),
        track('Latino', 'spa'),
        track('Track 3', null),
      ]),
    ).toEqual([
      { name: 'English', language: 'en', sdh: false },
      { name: 'French', language: 'fr', sdh: false },
      { name: 'German (Forced)', language: 'de', sdh: false },
      { name: 'English (Signs & Songs)', language: 'en', sdh: false },
      { name: 'Spanish (Latin America)', language: 'es', sdh: false },
      { name: 'Unknown', language: 'und', sdh: false },
    ])
  })

  it('marks SDH and CC labels, but not labels that deny them', () => {
    expect(
      formatHlsSubtitleTracks([
        track('English SDH', 'en'),
        track('Closed Captions', 'en'),
        track('English (non-SDH)', 'en'),
      ]),
    ).toEqual([
      { name: 'English (CC) (1)', language: 'en', sdh: true },
      { name: 'English (CC) (2)', language: 'en', sdh: true },
      { name: 'English', language: 'en', sdh: false },
    ])
  })

  it('adds Forced to forced tracks and keeps names unique', () => {
    expect(
      formatHlsSubtitleTracks([
        track('English', 'en'),
        track('English', 'en', true),
        track('Full', 'en'),
      ]).map((t) => t.name),
    ).toEqual(['English (1)', 'English (Forced)', 'English (2)'])
  })
})
