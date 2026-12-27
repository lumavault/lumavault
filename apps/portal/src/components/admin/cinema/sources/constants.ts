import { DownloadStep } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'

// Slots shown before the downloader first reports its own count. Matches defaultJobs in
// services/downloader/cmd/downloader/constants.go.
export const DEFAULT_WORKER_SLOTS = 6

export const DOWNLOADS_REFRESH_MS = 5000

// The API's largest page, so the live view sees every running job and up to 200 queued jobs.
export const ACTIVE_JOBS_PAGE_SIZE = 200

// Steps that report conversion progress: writing the video, the audio tracks, and the subtitles.
export const CONVERSION_STEPS: ReadonlySet<DownloadStep> = new Set([
  DownloadStep.CONVERTING,
  DownloadStep.CONVERTING_AUDIO,
  DownloadStep.EXTRACTING_SUBTITLES,
])

// Steps of an upgrade or re-download in the downloader's copy queue, where it holds no worker slot.
export const COPY_STEPS: ReadonlySet<DownloadStep> = new Set([
  DownloadStep.WAITING_FOR_COPIES,
  DownloadStep.COPYING,
])

// Steps after the fetch ends, when the downloader stops sending live stats.
export const FETCH_DONE_STEPS: ReadonlySet<DownloadStep> = new Set([
  DownloadStep.WAITING_FOR_CONVERSION,
  DownloadStep.CONVERTING,
  DownloadStep.CONVERTING_AUDIO,
  DownloadStep.EXTRACTING_SUBTITLES,
  DownloadStep.SAVING,
  ...COPY_STEPS,
])
