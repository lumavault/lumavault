import { subtitleTitleFromStream } from '#/ffmpeg.js'
import { describe, expect, it } from 'vitest'

describe('subtitleTitleFromStream', () => {
  it('derives SDH, CC, Audio Description, and Commentary from dispositions when untitled', () => {
    expect(subtitleTitleFromStream('', { hearing_impaired: 1 })).toBe('SDH')
    expect(
      subtitleTitleFromStream('', { hearing_impaired: 1, captions: 1 }),
    ).toBe('SDH')
    expect(subtitleTitleFromStream('', { captions: 1 })).toBe('CC')
    expect(subtitleTitleFromStream('', { descriptions: 1 })).toBe(
      'Audio Description',
    )
    expect(subtitleTitleFromStream('', { comment: 1 })).toBe('Commentary')
    expect(subtitleTitleFromStream('', { default: 1, forced: 1 })).toBe('')
  })

  it('appends disposition qualifiers without duplicating existing title labels', () => {
    expect(subtitleTitleFromStream('English', { hearing_impaired: 1 })).toBe(
      'English (SDH)',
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
