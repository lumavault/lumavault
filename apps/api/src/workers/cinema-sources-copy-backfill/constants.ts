// How often the worker looks for the next title to fetch again.
export const COPY_BACKFILL_INTERVAL_MS = 5 * 60 * 1000

// Titles one pass asks the sources about. More than a pass can queue, so this bounds the ones it
// looks past because a source does not answer or no release reaches their quality.
export const COPY_BACKFILL_BATCH_SIZE = 20

// Of those, how many episodes of one show may be left for later before its others are passed
// over, so a long show cannot fill the pass, nor one episode hold back its whole show.
export const COPY_BACKFILL_SHOW_MISS_CAP = 5
