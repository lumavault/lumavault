import { DownloadStep } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'

// Slots shown before the downloader first reports its own count. Matches defaultJobs in
// services/downloader/cmd/downloader/constants.go.
export const DEFAULT_WORKER_SLOTS = 6

// Steps after the fetch ends, when the downloader stops sending live stats.
export const FETCH_DONE_STEPS: ReadonlySet<DownloadStep> = new Set([
  DownloadStep.CONVERTING,
  DownloadStep.SAVING,
])
