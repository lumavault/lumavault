const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

// A link handed out this recently may still be playing; matches the read ticket lifetime.
export const RECENT_PLAYBACK_WINDOW_MS = 6 * HOUR_MS

// Someone partway through a title who touched it this recently is likely to come back.
export const PARTLY_WATCHED_WINDOW_MS = 14 * DAY_MS

// The episode after one finished this recently is what Continue Watching offers next.
export const NEXT_UP_WINDOW_MS = 14 * DAY_MS

// Covers newly requested titles and the auto-queued next episode before anyone plays them.
export const RECENTLY_ADDED_WINDOW_MS = 14 * DAY_MS

// How often the worker checks library usage against the cap.
export const EVICTION_INTERVAL_MS = 5 * 60 * 1000

// Eviction starts once usage passes this percent of the cap.
export const EVICTION_START_PERCENT = 90n

// Eviction stops once usage is under this percent of the cap, so it does not run every pass.
export const EVICTION_STOP_PERCENT = 80n
