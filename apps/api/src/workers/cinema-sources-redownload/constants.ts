const MINUTE_MS = 60 * 1000

// How often the worker tops up the re-download queue.
export const REDOWNLOAD_INTERVAL_MS = 5 * MINUTE_MS

// Re-downloads queued or running at once. Titles with an active job are shielded from
// eviction, so keeping this small leaves eviction room to free space for them.
export const REDOWNLOAD_ACTIVE_CAP = 6

// Of those, how many may be episodes of one show. Its episodes often share a torrent, and only
// one job downloads from a torrent at a time, so more would leave runners idle.
export const REDOWNLOAD_SHOW_CAP = 2

// Old files looked at per pass. More than the cap, so files left for later because a source
// is down do not keep the ones behind them from being queued.
export const REDOWNLOAD_BATCH_SIZE = 20

// Of those, how many may be episodes of one show, so a long show cannot fill the batch. More
// than the show cap, for the same reason.
export const REDOWNLOAD_SHOW_BATCH_SIZE = 5
