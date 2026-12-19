const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

// Hard blocks

// A link handed out this recently may still be playing; matches the read ticket lifetime.
export const RECENT_PLAYBACK_WINDOW_MS = 6 * HOUR_MS

// Keep score weights, in points per file. The score is points per GiB, so a big file needs
// many more points than a small one to stay.

// The base recency signal: worth this much on the day of last activity, halving every half-life.
export const LAST_ACTIVITY_POINTS = 10
export const LAST_ACTIVITY_HALF_LIFE_MS = 30 * DAY_MS

// Bonuses that fade linearly to zero over their window.
export const FADING_BONUS_WINDOW_MS = 14 * DAY_MS
// Someone stopped partway through and is likely to come back; worth more than a fresh add.
export const PARTLY_WATCHED_POINTS = 20
// The episode after one someone just finished is what Continue Watching offers next.
export const NEXT_UP_POINTS = 20
// Covers a new title and an auto-queued next episode before anyone plays them.
export const RECENTLY_ADDED_POINTS = 10

// Lasting bonuses.
// A pilot is where new viewers start a series, so it edges out other equally cold episodes.
export const PILOT_POINTS = 5
// A hand upload cannot be downloaded again, so it goes only after much colder downloaded files.
export const HAND_UPLOAD_POINTS = 100

// Usage bonuses, counting activity in the window below.
export const USAGE_WINDOW_MS = 90 * DAY_MS
// Each playback or offline download link handed out; small, since one viewing can hand out several.
export const PLAY_POINTS = 1
// Each different person who played the file; wide appeal matters more than one rewatcher.
export const DISTINCT_VIEWER_POINTS = 5
// Each request on the title; someone asked for it on purpose.
export const REQUEST_POINTS = 3
// Each viewer with Cinema access who saved the title, split across the title's files by size,
// so a saved movie and a saved series gain the same total.
export const MY_LIST_POINTS = 5
// Only each viewer's newest saves count, so saving everything protects nothing extra.
export const MY_LIST_SAVES_PER_VIEWER = 50

// Fair share

// A person over their fair share has their files' scores multiplied by (share / charge) to this
// power, so at 1 someone charged twice their share keeps half the score. Higher punishes harder.
export const FAIR_SHARE_EXPONENT = 1

// Worker

// How often the worker checks library usage against the cap.
export const EVICTION_INTERVAL_MS = 5 * 60 * 1000

// Eviction starts once usage passes this percent of the cap.
export const EVICTION_START_PERCENT = 90n

// Eviction stops once usage is under this percent of the cap, so it does not run every pass.
export const EVICTION_STOP_PERCENT = 80n
