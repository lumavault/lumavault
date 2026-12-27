import { formatMinutes, formatSpeed, formatTimeLeft } from '#lib/format-speed'
import { describe, expect, it } from 'vitest'

describe('formatSpeed', () => {
  it('reads bytes per second', () => {
    expect(formatSpeed(512n * 1024n)).toBe('512 KB/s')
    expect(formatSpeed(0n)).toBe('0 B/s')
  })
})

describe('formatTimeLeft', () => {
  it('rounds time left up to whole minutes under 10 min', () => {
    expect(formatTimeLeft(20)).toBe('Under 1 min left')
    expect(formatTimeLeft(61)).toBe('2 min left')
    expect(formatTimeLeft(540)).toBe('9 min left')
  })

  it('rounds up to 5 min steps under an hour', () => {
    expect(formatTimeLeft(541)).toBe('10 min left')
    expect(formatTimeLeft(660)).toBe('15 min left')
    expect(formatTimeLeft(3300)).toBe('55 min left')
    expect(formatTimeLeft(3420)).toBe('1 h left')
  })

  it('rounds up to 15 min steps from an hour up', () => {
    expect(formatTimeLeft(3600)).toBe('1 h left')
    expect(formatTimeLeft(3660)).toBe('1 h 15 min left')
    expect(formatTimeLeft(4500)).toBe('1 h 15 min left')
    expect(formatTimeLeft(7260)).toBe('2 h 15 min left')
  })
})

describe('formatMinutes', () => {
  it('switches to hours from one hour up', () => {
    expect(formatMinutes(59)).toBe('59 min')
    expect(formatMinutes(60)).toBe('1 h')
    expect(formatMinutes(125)).toBe('2 h 5 min')
  })
})
