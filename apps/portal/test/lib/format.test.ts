import { formatDurationMs, initialsFor } from '#/lib/format'
import { describe, expect, it } from 'vitest'

describe('initialsFor', () => {
  it('uses name words when present', () => {
    expect(initialsFor('Ada Lovelace', 'ada@example.com')).toBe('AL')
  })

  it('falls back to the email when the name is missing', () => {
    expect(initialsFor(undefined, 'vish@example.com')).toBe('VI')
    expect(initialsFor('', 'vish@example.com')).toBe('VI')
  })
})

describe('formatDurationMs', () => {
  it.each([
    [850, '850 ms'],
    [8_500, '8.5 s'],
    [45_000, '45 s'],
    [59_600, '1 min'],
    [845_000, '14 min 5 s'],
    [3_600_000, '1 h'],
    [8_040_000, '2 h 14 min'],
    [8_069_000, '2 h 14 min'],
  ])('shows %d ms as %s', (ms, text) => {
    expect(formatDurationMs(ms)).toBe(text)
  })
})
