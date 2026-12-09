// How long worker run history is kept. Every run is kept, including no-op ones.
export const WORKER_RUN_RETENTION_MS = 14 * 24 * 60 * 60 * 1000

// Longest error message stored for a failed run.
export const WORKER_RUN_ERROR_MAX_CHARS = 1000
