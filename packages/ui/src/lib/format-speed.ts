import { formatBytes } from '#lib/format-bytes'

// Time left reads in whole minutes up to this many minutes, then in coarser steps, so a long
// estimate does not change on every update.
const EXACT_MINUTES_UNDER = 10
const HOUR_MINUTES = 60
const STEP_UNDER_HOUR_MINUTES = 5
const STEP_FROM_HOUR_MINUTES = 15

export function formatSpeed(bytesPerSecond: bigint): string {
  return `${formatBytes(bytesPerSecond)}/s`
}

// Whole minutes as minutes, or hours and minutes from one hour up.
export function formatMinutes(minutes: number): string {
  if (minutes < 60) {
    return `${minutes} min`
  }
  const rest = minutes % 60
  const hours = Math.floor(minutes / 60)
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

// Rounds up, so a download never reads as done early: to whole minutes under 10 min, to 5 min
// under an hour, and to 15 min from an hour up.
export function formatTimeLeft(seconds: number): string {
  if (seconds < 60) {
    return 'Under 1 min left'
  }
  const minutes = Math.ceil(seconds / 60)
  const step =
    minutes < EXACT_MINUTES_UNDER
      ? 1
      : minutes < HOUR_MINUTES
        ? STEP_UNDER_HOUR_MINUTES
        : STEP_FROM_HOUR_MINUTES
  return `${formatMinutes(Math.ceil(minutes / step) * step)} left`
}
