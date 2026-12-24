// Formats a runtime in minutes as "1h 52m", or an empty string when unknown.
export function formatRuntime(minutes: number): string {
  if (minutes <= 0) {
    return ''
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) {
    return `${rest}m`
  }
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`
}

// Short episode label such as "S1 E3".
export function episodeCode(seasonNumber: number, episodeNumber: number) {
  return `S${seasonNumber} E${episodeNumber}`
}

// Formats seconds as a clock such as "1:02:05" or "4:09".
export function formatClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = String(seconds % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

const calendarDayFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

// Formats a calendar date (YYYY-MM-DD) such as "Dec 24". It is read and shown in UTC, so it is
// the same day in every time zone.
export function formatCalendarDay(date: string): string {
  return calendarDayFormat.format(new Date(`${date}T00:00:00Z`))
}

// True when a calendar date (YYYY-MM-DD) is after the viewer's own today. False when empty.
export function isAfterToday(date: string, now = new Date()): boolean {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
  return date > local.toISOString().slice(0, 10)
}
