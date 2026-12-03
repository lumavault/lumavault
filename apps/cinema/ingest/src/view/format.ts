import { basename } from 'node:path'

import type { IngestEvent, VideoStep } from '../types.js'

/** Short human duration such as 45s, 2m 05s, or 1h 03m. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`
  return `${s}s`
}

/** A fixed-width text bar for a percent from 0 to 100. */
export function progressBar(percent: number, width: number): string {
  const filled = Math.round((Math.min(100, Math.max(0, percent)) / 100) * width)
  return '█'.repeat(filled) + '░'.repeat(width - filled)
}

export const STEP_LABELS: Record<VideoStep, string> = {
  probing: 'reading',
  converting: 'converting',
  subtitles: 'extracting subtitles',
  hashing: 'hashing',
  uploading: 'uploading',
  finishing: 'adding to library',
  'uploading-subtitles': 'uploading subtitles',
}

/**
 * Plain log lines for output that is not a terminal. Step changes are printed once each,
 * without percentages, so piped logs stay short.
 */
export function createPlainPrinter(write: (line: string) => void) {
  const lastStep = new Map<string, VideoStep>()
  return (event: IngestEvent) => {
    switch (event.type) {
      case 'ready':
        write(`watching ${event.ingestDir} as ${event.email}`)
        break
      case 'step':
        if (lastStep.get(event.video) !== event.step) {
          lastStep.set(event.video, event.step)
          write(`${STEP_LABELS[event.step]} ${basename(event.video)}`)
        }
        break
      case 'ingested':
        lastStep.delete(event.video)
        write(`ingested ${event.video} as media file ${event.mediaFileId}`)
        break
      case 'failed':
        lastStep.delete(event.video)
        write(
          `could not ingest ${event.video}, retrying at ${new Date(event.retryAt).toLocaleTimeString()}: ${event.message}`,
        )
        break
      case 'removed':
        if (!event.hadVideos)
          write(`removed ${event.release} with nothing to ingest`)
        break
      case 'subtitles-imported':
        write(
          `uploaded ${event.count} archived ${event.count === 1 ? 'subtitle' : 'subtitles'} for media file ${event.mediaFileId}`,
        )
        break
      case 'subtitle-warning':
        write(`subtitle warning: ${event.message}`)
        break
      case 'error':
        write(`ingest pass failed: ${event.message}`)
        break
    }
  }
}
