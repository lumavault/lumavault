import { formatMinutes, formatSpeed, formatTimeLeft } from '#lib/format-speed'
import { describe, expect, it } from 'vitest'

describe('formatSpeed', () => {
  it('reads bytes per second', () => {
    expect(formatSpeed(512n * 1024n)).toBe('512 KB/s')
    expect(formatSpeed(0n)).toBe('0 B/s')
  })
})

describe('formatTimeLeft', () => {
  it('rounds time left up to whole minutes', () => {
    expect(formatTimeLeft(20)).toBe('Under 1 min left')
    expect(formatTimeLeft(61)).toBe('2 min left')
    expect(formatTimeLeft(3600)).toBe('1 h left')
    expect(formatTimeLeft(3900)).toBe('1 h 5 min left')
  })
})

describe('formatMinutes', () => {
  it('switches to hours from one hour up', () => {
    expect(formatMinutes(59)).toBe('59 min')
    expect(formatMinutes(60)).toBe('1 h')
    expect(formatMinutes(125)).toBe('2 h 5 min')
  })
})
