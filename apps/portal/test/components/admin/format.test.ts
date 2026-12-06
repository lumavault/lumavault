import { formatRelativeTime } from '#/components/admin/format'
import { describe, expect, it } from 'vitest'

// Expected phrases come from the same Intl formatter, so the test holds in any locale.
const calendar = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
const span = new Intl.RelativeTimeFormat(undefined, { numeric: 'always' })

function at(day: number, hour: number, minute = 0): Date {
  return new Date(2026, 11, day, hour, minute)
}

describe('formatRelativeTime', () => {
  it('calls an earlier time on the same calendar day today, not yesterday', () => {
    const now = at(6, 23, 30).getTime()
    expect(formatRelativeTime(at(6, 1), now)).toBe(calendar.format(0, 'day'))
  })

  it('calls a later time on the same calendar day today, not tomorrow', () => {
    const now = at(6, 0, 30).getTime()
    expect(formatRelativeTime(at(6, 23), now)).toBe(calendar.format(0, 'day'))
  })

  it('counts calendar days, so a moment two dates ahead is in 2 days', () => {
    const now = at(6, 23).getTime()
    expect(formatRelativeTime(at(8, 10), now)).toBe(calendar.format(2, 'day'))
  })

  it('calls the next calendar date tomorrow and the previous one yesterday', () => {
    const now = at(6, 23).getTime()
    expect(formatRelativeTime(at(7, 21), now)).toBe(calendar.format(1, 'day'))
    expect(formatRelativeTime(at(5, 1), now)).toBe(calendar.format(-1, 'day'))
  })

  it('uses minutes and hours for moments under a day away', () => {
    const now = at(6, 12).getTime()
    expect(formatRelativeTime(at(6, 12, 10), now)).toBe(
      calendar.format(10, 'minute'),
    )
    expect(formatRelativeTime(at(6, 9), now)).toBe(calendar.format(-3, 'hour'))
  })

  it('reads a protobuf timestamp in seconds', () => {
    const now = at(6, 12).getTime()
    const seconds = BigInt(Math.floor(at(6, 12, 5).getTime() / 1000))
    expect(formatRelativeTime({ seconds }, now)).toBe(
      calendar.format(5, 'minute'),
    )
  })

  it('phrases months as a rounded span, not as next month', () => {
    const now = at(1, 12).getTime()
    expect(formatRelativeTime(at(31, 12), now)).toBe(span.format(1, 'month'))
  })
})
