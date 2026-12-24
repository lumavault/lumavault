const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

// How often the worker releases due copies and looks for files to upgrade.
export const UPGRADE_INTERVAL_MS = 10 * MINUTE_MS

// Long enough for most disc releases, while titles that never get one stop being checked.
export const UPGRADE_MAX_FILE_AGE_MS = 180 * DAY_MS

// A file is checked for a better copy at most this often.
export const UPGRADE_CHECK_INTERVAL_MS = DAY_MS

// Files checked per pass. Each asks every enabled source, so passes stay short.
export const UPGRADE_BATCH_SIZE = 20

// Pending objects released per pass.
export const RELEASE_BATCH_SIZE = 100

// Upgrade jobs never come from a viewer, so they wait behind everything a viewer asked for.
export const UPGRADE_JOB_PRIORITY = 'low'
