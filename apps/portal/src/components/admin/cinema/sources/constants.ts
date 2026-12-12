import { DownloadStep } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'

// Slots shown before the downloader first reports its own count. Matches defaultJobs in
// services/downloader/cmd/downloader/constants.go.
export const DEFAULT_WORKER_SLOTS = 6

// How long to wait before reopening the live download stats stream after it fails.
export const DOWNLOAD_STATS_RETRY_MS = 5_000

// How long the live stats stream may go quiet before it counts as dropped. The server sends a
// heartbeat every 15 seconds, so this allows one to go missing.
export const DOWNLOAD_STATS_STALL_MS = 30_000

// Steps after the fetch ends, when the downloader stops sending live stats.
export const FETCH_DONE_STEPS: ReadonlySet<DownloadStep> = new Set([
  DownloadStep.CONVERTING,
  DownloadStep.SAVING,
])
