import type { DownloadStepValue } from './types.js'

// Re-downloads claimed at once, below the downloader's 6 slots so requests and upgrades always
// find room. The copy backfill's jobs count against it too.
export const REDOWNLOAD_RUNNING_CAP = 3

// Sources are first asked for an episode this many days before its TMDB air date, at 00:00 UTC.
export const RELEASE_LEAD_DAYS = 1

export const DAY_MS = 24 * 60 * 60 * 1000

// A Download job for an episode keeps looking for a copy this many days after its release time,
// instead of ending Unavailable at once.
export const FRESH_RELEASE_DAYS = 14

// Check now works on a job at most this often, whoever presses it.
export const CHECK_NOW_COOLDOWN_MS = 5 * 60 * 1000

// After a Check now press finds nothing, the job is checked again at most this long after it.
export const CHECK_NOW_RECHECK_MS = 30 * 60 * 1000

// Steps of an upgrade or re-download in the downloader's copy queue. It goes back and forth between
// them as other work goes ahead of it.
export const COPY_STEPS: DownloadStepValue[] = ['waiting_for_copies', 'copying']

// Steps after the file is fetched, when the downloader has let go of the job's torrent.
export const FETCH_DONE_STEPS: DownloadStepValue[] = [
  'waiting_for_conversion',
  'converting',
  'converting_audio',
  'extracting_subtitles',
  'saving',
  ...COPY_STEPS,
]

// Postgres advisory lock key for choosing the torrent a job starts on. Any fixed number works,
// as long as no other lock uses it.
export const TORRENT_CHOICE_LOCK_KEY = 0x4c554d54
