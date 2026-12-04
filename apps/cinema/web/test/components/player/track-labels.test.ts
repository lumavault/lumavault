import {
  baseLanguage,
  canonicalLanguage,
  formatAudioTrackLabel,
  formatAudioTrackLabels,
  subtitleTrackLabel,
  subtitleTrackLabels,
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

describe('subtitleTrackLabel', () => {
  it('normalizes noisy container, provider, and bracketed labels into clean display text', () => {
    expect(
      subtitleTrackLabel({ language: 'en', label: '', isForced: false }),
    ).toBe('English')
    expect(
      subtitleTrackLabel({
        language: 'eng',
        label: 'English [SDH]',
        isForced: false,
      }),
    ).toBe('English (CC)')
    expect(
      subtitleTrackLabel({
        language: 'en',
        label: '3_English.HI.Netflix',
        isForced: false,
      }),
    ).toBe('English (CC)')
    expect(
      subtitleTrackLabel({
        language: 'en',
        label: 'English - Full',
        isForced: false,
      }),
    ).toBe('English')
    expect(
      subtitleTrackLabel({
        language: 'en',
        label: 'English (Non-SDH)',
        isForced: false,
      }),
    ).toBe('English')
    expect(
      subtitleTrackLabel({
        language: 'en',
        label: 'Signs & Songs',
        isForced: true,
      }),
    ).toBe('English (Signs & Songs, Forced)')
    expect(
      subtitleTrackLabel({
        language: 'en',
        label: "Director's Commentary",
        isForced: false,
      }),
    ).toBe('English (Commentary)')
  })

  it('normalizes regional variants and native language names without duplication', () => {
    expect(
      subtitleTrackLabel({
        language: 'es-419',
        label: 'Español (Latinoamérica) [Forced]',
        isForced: true,
      }),
    ).toBe('Spanish (Latin America, Forced)')
    expect(
      subtitleTrackLabel({
        language: 'es',
        label: 'Español (Latinoamérica)',
        isForced: false,
      }),
    ).toBe('Spanish (Latin America)')
    expect(
      subtitleTrackLabel({
        language: 'pt-BR',
        label: 'Português (Brasil) [SDH]',
        isForced: false,
      }),
    ).toBe('Portuguese (Brazil, CC)')
    expect(
      subtitleTrackLabel({
        language: 'fr',
        label: 'European (Forced)',
        isForced: true,
      }),
    ).toBe('French (European, Forced)')
    expect(
      subtitleTrackLabel({
        language: 'zh-Hans',
        label: '中文 (简体)',
        isForced: false,
      }),
    ).toBe('Chinese (Simplified)')
    expect(
      subtitleTrackLabel({
        language: 'ja',
        label: '日本語 (Amazon)',
        isForced: false,
      }),
    ).toBe('Japanese')
  })

  it('infers language from raw label when language tag is empty or undetermined', () => {
    expect(
      subtitleTrackLabel({
        language: '',
        label: '2_English.SDH',
        isForced: false,
      }),
    ).toBe('English (CC)')
    expect(
      subtitleTrackLabel({
        language: 'und',
        label: 'Español (Latinoamérica)',
        isForced: false,
      }),
    ).toBe('Spanish (Latin America)')
    expect(
      subtitleTrackLabel({
        language: 'und',
        label: 'Subtitles',
        isForced: false,
      }),
    ).toBe('Unknown')
  })

  it('numbers duplicate normalized labels in track order', () => {
    const labels = subtitleTrackLabels([
      { id: 'a', language: 'en', label: 'English - Full', isForced: false },
      { id: 'b', language: 'en', label: 'English (Netflix)', isForced: false },
      { id: 'c', language: 'en', label: 'SDH', isForced: false },
    ])
    expect(labels.get('a')).toBe('English (1)')
    expect(labels.get('b')).toBe('English (2)')
    expect(labels.get('c')).toBe('English (CC)')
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
