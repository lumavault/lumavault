import type { DownloadStepValue } from './types.js'

// Re-downloads claimed at once, below the downloader's 6 slots so requests and upgrades always
// find room. The copy sweep's jobs will count against it too.
export const REDOWNLOAD_RUNNING_CAP = 3

// Steps after the file is fetched, when the downloader has let go of the job's torrent.
export const FETCH_DONE_STEPS: DownloadStepValue[] = [
  'waiting_for_conversion',
  'converting',
  'finishing_conversion',
  'saving',
  'copying',
]

// Postgres advisory lock key for choosing the torrent a job starts on. Any fixed number works,
// as long as no other lock uses it.
export const TORRENT_CHOICE_LOCK_KEY = 0x4c554d54
