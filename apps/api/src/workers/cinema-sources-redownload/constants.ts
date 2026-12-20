const MINUTE_MS = 60 * 1000

// How often the worker tops up the re-download queue.
export const REDOWNLOAD_INTERVAL_MS = 10 * MINUTE_MS

// Re-downloads queued or running at once. Titles with an active job are shielded from
// eviction, so keeping this small leaves eviction room to free space for them.
export const REDOWNLOAD_ACTIVE_CAP = 4

// Old files looked at per pass. More than the cap, so files no source answers for cannot keep
// the ones behind them from being queued.
export const REDOWNLOAD_BATCH_SIZE = 20
