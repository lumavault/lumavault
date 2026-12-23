// How often the worker looks for the next title to fetch again.
export const COPY_BACKFILL_INTERVAL_MS = 5 * 60 * 1000

// Titles one pass asks the sources about. A pass queues only one, so this bounds the ones it
// looks past because a source does not answer or no release reaches their quality.
export const COPY_BACKFILL_BATCH_SIZE = 20
