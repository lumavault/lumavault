const SECOND_MS = 1000
const MINUTE_MS = 60 * SECOND_MS
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
const DAYS_PER_MONTH = 30
const DAYS_PER_YEAR = 365

// Moves into the next unit a little early, so 55 minutes reads as in 1 hour, not in 55 minutes.
const UNIT_ROUNDING = 0.9

const calendarFormat = new Intl.RelativeTimeFormat(undefined, {
  numeric: 'auto',
})

// Months and years are rounded spans, so they never claim a calendar word like last month.
const spanFormat = new Intl.RelativeTimeFormat(undefined, {
  numeric: 'always',
})

function localMidnight(ms: number): number {
  const date = new Date(ms)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** Phrases a moment against now, such as "in 5 days", "yesterday" or "3 minutes ago". */
export function formatRelativeTime(
  value: { seconds: bigint } | Date,
  now = Date.now(),
): string {
  const time =
    value instanceof Date ? value.getTime() : Number(value.seconds) * 1000
  const diff = time - now
  const elapsed = Math.abs(diff)
  if (elapsed < MINUTE_MS * UNIT_ROUNDING) {
    return calendarFormat.format(0, 'second')
  }
  if (elapsed < HOUR_MS * UNIT_ROUNDING) {
    return calendarFormat.format(Math.round(diff / MINUTE_MS), 'minute')
  }
  if (elapsed < DAY_MS * UNIT_ROUNDING) {
    return calendarFormat.format(Math.round(diff / HOUR_MS), 'hour')
  }
  // Days count local midnights, so yesterday and tomorrow always match the date shown beside them.
  const days = Math.round((localMidnight(time) - localMidnight(now)) / DAY_MS)
  if (Math.abs(days) < DAYS_PER_MONTH * UNIT_ROUNDING) {
    return calendarFormat.format(days, 'day')
  }
  if (Math.abs(days) < DAYS_PER_YEAR * UNIT_ROUNDING) {
    return spanFormat.format(Math.round(days / DAYS_PER_MONTH), 'month')
  }
  return spanFormat.format(Math.round(days / DAYS_PER_YEAR), 'year')
}
