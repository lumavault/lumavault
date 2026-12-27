import {
  audioRefusal,
  keptSecond,
  missingAudio,
  wantedAudio,
} from '#/routers/cinema-sources/replacement-audio.js'
import { describe, expect, it } from 'vitest'

function tracks(...languages: (string | null)[]) {
  return languages.map((language) => ({ language, label: '' }))
}

function commentary(language: string) {
  return { language, label: "Director's Commentary" }
}

describe('wantedAudio', () => {
  it('wants the saved language, else the original one, plus English', () => {
    expect(wantedAudio('hi', 'te')).toEqual({ main: 'hi', second: 'en' })
    expect(wantedAudio(null, 'ja')).toEqual({ main: 'ja', second: 'en' })
    expect(wantedAudio(null, null)).toEqual({ main: null, second: 'en' })
  })

  it('wants the original language second when the main audio is English', () => {
    expect(wantedAudio('en', 'ja')).toEqual({ main: 'en', second: 'ja' })
  })
})

describe('audioRefusal', () => {
  it.each([
    ['tl', 'fil'],
    ['sh', 'sr-Latn'],
  ])('matches %s, whose tracks are saved as %s', (code, tag) => {
    const wanted = wantedAudio(null, code)
    expect(audioRefusal(wanted, tracks(tag), tracks(tag))).toBeNull()
    expect(audioRefusal(wanted, tracks(tag), tracks('en'))).not.toBeNull()
  })

  const japanese = wantedAudio(null, 'ja')

  it.each([
    ['no main audio', tracks('en'), tracks('en')],
    ['a lost second language', tracks('ja', 'en'), tracks('ja')],
    [
      'a lost second language beside an untagged track',
      tracks('ja', 'en'),
      tracks('ja', null),
    ],
    [
      'a lost second language when an untagged track may be the main audio',
      tracks(null, 'en'),
      tracks('ja'),
    ],
    ['an untagged track for an English copy', tracks('en'), tracks(null)],
    ['an untagged track for a known main audio', tracks('ja'), tracks(null)],
    ['a mul track for a known main audio', tracks('ja'), tracks('mul')],
    ['no audio at all', tracks(null), tracks()],
    ['only commentary', tracks('ja'), [commentary('ja')]],
    [
      'a second language kept only as commentary',
      tracks('ja', 'en'),
      [...tracks('ja'), commentary('en')],
    ],
  ])('refuses %s', (_why, stored, next) => {
    expect(audioRefusal(japanese, stored, next)).not.toBeNull()
  })

  it.each([
    [
      'both languages, by region too',
      tracks('ja', 'en'),
      tracks('en-US', 'ja-JP'),
    ],
    ['the main audio the stored copy lacks', tracks('fr'), tracks('ja')],
    ['the main audio for an English copy', tracks('en'), tracks('ja')],
    [
      'an untagged track when the stored main audio is not known',
      tracks(null),
      tracks(null),
    ],
    ['a lost language nobody asked for', tracks('ja', 'fr'), tracks('ja')],
    [
      'a lost commentary track',
      [...tracks('ja'), commentary('en')],
      tracks('ja'),
    ],
    ['a silent film for a silent film', tracks(), tracks()],
  ])('accepts %s', (_why, stored, next) => {
    expect(audioRefusal(japanese, stored, next)).toBeNull()
  })

  it('checks only for English when the main audio is not known', () => {
    const unknown = wantedAudio(null, null)
    expect(audioRefusal(unknown, tracks('ja'), tracks('fr'))).toBeNull()
    expect(audioRefusal(unknown, tracks('en'), tracks('fr'))).not.toBeNull()
  })
})

describe('keptSecond', () => {
  it.each([
    ['en', ['ja', 'en']],
    ['en', ['en', null]],
    [null, ['en']],
    [null, ['ja']],
    [null, [null]],
  ])('is %s for a copy tagged %j', (kept, stored) => {
    expect(keptSecond(wantedAudio(null, 'ja'), tracks(...stored))).toBe(kept)
  })
})

describe('missingAudio', () => {
  const japanese = wantedAudio(null, 'ja')

  it.each([
    ['the main audio', ['en'], 'main'],
    ['the second language', ['ja'], 'second'],
    ['nothing', ['ja', 'en'], null],
    ['nothing it can be sure of beside an untagged track', ['en', null], null],
    ['nothing without any tracks', [], null],
  ])('finds an episode lacks %s', (_name, stored, missing) => {
    expect(missingAudio(japanese, tracks(...stored), true)).toBe(missing)
  })

  it('does not count commentary', () => {
    expect(
      missingAudio(japanese, [...tracks('ja'), commentary('en')], true),
    ).toBe('second')
  })

  it('looks for the original language when the main audio is English', () => {
    const wanted = wantedAudio('en', 'ja')
    expect(missingAudio(wanted, tracks('en'), true)).toBe('second')
  })

  it('wants only the main audio for a movie', () => {
    expect(missingAudio(japanese, tracks('ja'), false)).toBeNull()
    expect(missingAudio(japanese, tracks('en'), false)).toBe('main')
  })

  it('wants nothing while the main audio is not known', () => {
    expect(missingAudio(wantedAudio(null, null), tracks('ja'), true)).toBeNull()
  })
})
