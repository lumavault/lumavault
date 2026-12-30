import type { TmdbSeriesStatus } from '#/lib/tmdb/index.js'

// How often the upcoming worker runs. Each run reads every series that is due.
export const UPCOMING_INTERVAL_MS = 60 * 60 * 1000

// How long a series waits between reads, and how long an ended or cancelled one waits.
export const UPCOMING_READ_EVERY_MS = 24 * 60 * 60 * 1000
export const UPCOMING_ENDED_READ_EVERY_MS = 7 * 24 * 60 * 60 * 1000

// TMDB statuses of a series that airs nothing new, read weekly in case that changes.
export const ENDED_STATUSES: TmdbSeriesStatus[] = ['ended', 'canceled']
