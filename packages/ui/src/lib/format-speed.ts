import { formatBytes } from '#lib/format-bytes'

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

// Rounds up to whole minutes, so a download never reads as done early.
export function formatTimeLeft(seconds: number): string {
  if (seconds < 60) {
    return 'Under 1 min left'
  }
  return `${formatMinutes(Math.ceil(seconds / 60))} left`
}
