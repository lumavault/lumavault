// Re-downloads claimed at once, below the downloader's 6 slots so requests and upgrades always
// find room. The copy sweep's jobs will count against it too.
export const REDOWNLOAD_RUNNING_CAP = 2

// Sources are first asked for an episode this many days before its TMDB air date, at 00:00 UTC.
export const RELEASE_LEAD_DAYS = 1

export const DAY_MS = 24 * 60 * 60 * 1000
