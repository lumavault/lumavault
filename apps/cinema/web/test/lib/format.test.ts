import { formatCalendarDay, isAfterToday } from '#/lib/format'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('calendar dates west of UTC', () => {
  beforeEach(() => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('formats the date itself, not the day before', () => {
    expect(new Date('2026-12-24').getDate()).toBe(23)
    expect(formatCalendarDay('2026-12-24')).toBe('Dec 24')
  })

  it("compares against the viewer's own day", () => {
    // Still Dec 23 in Los Angeles, already Dec 24 in UTC.
    const evening = new Date('2026-12-24T05:00:00Z')
    expect(isAfterToday('2026-12-24', evening)).toBe(true)
    expect(isAfterToday('2026-12-23', evening)).toBe(false)
    expect(isAfterToday('', evening)).toBe(false)
  })
})
