import {
  baseLanguage,
  canonicalLanguage,
  formatAudioTrackLabel,
  formatAudioTrackLabels,
} from '#/components/player/track-labels'
import { describe, expect, it } from 'vitest'

describe('canonicalLanguage and baseLanguage', () => {
  it('canonicalizes ISO 639-2, underscores, and region/script subtags', () => {
    expect(canonicalLanguage('en')).toBe('en')
    expect(canonicalLanguage('eng')).toBe('en')
    expect(canonicalLanguage('fre')).toBe('fr')
    expect(canonicalLanguage('pt_br')).toBe('pt-BR')
    expect(canonicalLanguage('es_419')).toBe('es-419')
    expect(canonicalLanguage('zh_hans')).toBe('zh-Hans')
    expect(canonicalLanguage('und')).toBe('')
    expect(canonicalLanguage('zxx')).toBe('')
    expect(canonicalLanguage('')).toBe('')
    expect(canonicalLanguage('not-a-real-lang-tag-999')).toBe('')
  })

  it('extracts lowercase primary language subtag and ignores undetermined codes', () => {
    expect(baseLanguage('eng')).toBe('en')
    expect(baseLanguage('en_US')).toBe('en')
    expect(baseLanguage('pt-BR')).toBe('pt')
    expect(baseLanguage('es-419')).toBe('es')
    expect(baseLanguage('und')).toBe('')
    expect(baseLanguage('')).toBe('')
  })
})

describe('formatAudioTrackLabel', () => {
  it('formats clean language + channel layout while stripping codec and bitrate noise', () => {
    expect(
      formatAudioTrackLabel(
        { language: 'en', label: 'Surround 5.1', channels: 6 },
        0,
      ),
    ).toBe('English (5.1)')
    expect(
      formatAudioTrackLabel(
        { language: 'ja', label: 'DDP 2.0', channels: 2 },
        1,
      ),
    ).toBe('Japanese (Stereo)')
    expect(
      formatAudioTrackLabel(
        {
          language: 'eng',
          label: 'English AC3 5.1 / 48 kHz / 640 kbps',
          channels: 6,
        },
        0,
      ),
    ).toBe('English (5.1)')
    expect(
      formatAudioTrackLabel({ language: 'tr', label: 'tr', channels: 0 }, 0),
    ).toBe('Turkish')
  })

  it('preserves meaningful qualifiers like Commentary, Audio Description, Original, and variants', () => {
    expect(
      formatAudioTrackLabel(
        { language: 'en', label: "Director's Commentary", channels: 2 },
        0,
      ),
    ).toBe('English (Commentary, Stereo)')
    expect(
      formatAudioTrackLabel(
        { language: 'en', label: 'English (Audio Description)', channels: 6 },
        0,
      ),
    ).toBe('English (Audio Description, 5.1)')
    expect(
      formatAudioTrackLabel(
        { language: 'ja', label: 'Japanese (Original)', channels: 6 },
        0,
      ),
    ).toBe('Japanese (Original, 5.1)')
    expect(
      formatAudioTrackLabel(
        { language: 'es-419', label: 'Español (Latinoamérica)', channels: 6 },
        0,
      ),
    ).toBe('Spanish (Latin America, 5.1)')
  })

  it('falls back cleanly when language is missing and numbers duplicates', () => {
    expect(
      formatAudioTrackLabel(
        { language: '', label: 'Surround 5.1', channels: 6 },
        0,
      ),
    ).toBe('Audio 1 (5.1)')
    expect(
      formatAudioTrackLabel(
        { language: '', label: 'English 5.1', channels: 0 },
        0,
      ),
    ).toBe('English (5.1)')
    expect(
      formatAudioTrackLabels([
        { language: 'en', label: 'Surround 5.1', channels: 6 },
        { language: 'en', label: 'English AC3 5.1', channels: 6 },
      ]),
    ).toEqual(['English (5.1) (1)', 'English (5.1) (2)'])
  })
})
