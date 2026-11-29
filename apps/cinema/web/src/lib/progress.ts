import type { WatchProgress } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

// Share of the item watched, from 0 to 1. Finished items count as fully watched.
export function progressFraction(progress: WatchProgress | undefined): number {
  if (!progress) {
    return 0
  }
  if (progress.finished) {
    return 1
  }
  const duration = Number(progress.durationMs)
  if (duration <= 0) {
    return 0
  }
  return Math.min(1, Math.max(0, Number(progress.positionMs) / duration))
}

// Resume only makes sense part way through: a finished or reset item starts over.
export function canResume(progress: WatchProgress | undefined): boolean {
  return Boolean(progress && !progress.finished && progress.positionMs > 0n)
}
