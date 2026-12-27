import {
  episodeAudioText,
  titleAudioText,
  type CopyAudio,
} from '#/components/sources/title-audio'
import { describe, expect, it } from 'vitest'

function audio(
  originalLanguage: string,
  mainAudioLanguage: string,
  storedAudioLanguages: string[] = [],
): CopyAudio {
  return { originalLanguage, mainAudioLanguage, storedAudioLanguages }
}

describe('titleAudioText', () => {
  it.each([
    ['an English original in English', audio('en', '', ['en']), 'English'],
    [
      'an English original with a second track',
      audio('en', 'en', ['fr', 'en']),
      'English, French',
    ],
    ['an English original not stored', audio('en', ''), 'English'],
    [
      'an English original changed to Hindi',
      audio('en', 'hi', ['en', 'hi']),
      'Hindi, English (original)',
    ],
    [
      'an English original stored without English',
      audio('en', '', ['hi']),
      'Hindi (no English copy yet) · Original: English',
    ],
    [
      'a foreign original in its own language',
      audio('ja', '', ['en', 'ja']),
      'Japanese (original), English',
    ],
    [
      'a dub without the original track',
      audio('te', 'hi', ['en', 'hi']),
      'Hindi, English · Original: Telugu',
    ],
    ['a dub not stored yet', audio('te', 'hi'), 'Hindi · Original: Telugu'],
    ['a foreign original not stored', audio('ja', ''), 'Japanese (original)'],
    [
      'a copy without the main audio',
      audio('te', 'hi', ['en']),
      'English (no Hindi copy yet) · Original: Telugu',
    ],
    [
      'only the original stored after a change',
      audio('te', 'hi', ['te']),
      'Telugu (original, no Hindi copy yet)',
    ],
    [
      'the original and a second track stored after a change',
      audio('te', 'hi', ['te', 'en']),
      'Telugu (original), English (no Hindi copy yet)',
    ],
    [
      'an untagged track, which may be the main audio',
      audio('te', 'hi', ['und']),
      'Unknown · Original: Telugu',
    ],
    [
      'an untagged track beside a tagged one',
      audio('ja', 'hi', ['und', 'ja']),
      'Japanese (original), Unknown',
    ],
    ['nothing known', audio('', ''), 'Unknown'],
    ['a stored copy, nothing else known', audio('', '', ['en']), 'English'],
    [
      'an unknown original with a chosen language missing',
      audio('', 'hi', ['en']),
      'English (no Hindi copy yet)',
    ],
  ])('words %s', (_, given, expected) => {
    expect(titleAudioText(given)).toBe(`Audio: ${expected}`)
  })
})

describe('episodeAudioText', () => {
  it('speaks up only for a stored episode that lacks the main audio', () => {
    expect(episodeAudioText(audio('ja', 'hi', ['ja']))).toBe(
      'Audio: Japanese (no Hindi copy yet)',
    )
    expect(episodeAudioText(audio('ja', '', ['ja']))).toBeUndefined()
    expect(episodeAudioText(audio('ja', 'hi', ['ja', 'und']))).toBeUndefined()
    expect(episodeAudioText(audio('ja', 'hi'))).toBeUndefined()
  })
})
