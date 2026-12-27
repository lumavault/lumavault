const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

// How often the sweep checks a batch of due titles.
export const TITLE_AVAILABILITY_INTERVAL_MS = MINUTE_MS

// Titles checked per run. Titles are checked one after another, so each source gets one ask at a
// time and viewers' requests are not slowed.
export const TITLE_AVAILABILITY_BATCH_SIZE = 10

// When a title is checked again after each answer. A no rechecks daily so new releases appear.
export const RECHECK_YES_MS = 7 * DAY_MS
export const RECHECK_NO_MS = DAY_MS
export const RETRY_UNKNOWN_MS = HOUR_MS

// Recently watched library titles whose similar titles are checked before the rest.
export const SEED_TITLE_LIMIT = 20

// How far into a title a viewer must get for it to count as watched. Keep in step with
// HOME_WATCHED_POSITION_MS, so the sweep favors the titles Home builds shelves from.
export const WATCHED_POSITION_MS = 10n * 60n * 1000n
