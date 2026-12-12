import { formatBytes } from '#lib/format-bytes'

export function formatSpeed(bytesPerSecond: bigint): string {
  return `${formatBytes(bytesPerSecond)}/s`
}

// Rounds up to whole minutes, so a download never reads as done early.
export function formatTimeLeft(seconds: number): string {
  if (seconds < 60) {
    return 'Under 1 min left'
  }
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 60) {
    return `${minutes} min left`
  }
  const rest = minutes % 60
  return rest === 0
    ? `${minutes / 60} h left`
    : `${Math.floor(minutes / 60)} h ${rest} min left`
}
