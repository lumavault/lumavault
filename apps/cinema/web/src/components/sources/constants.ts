// How often the Discovery title page refreshes request statuses while one is Requested or Preparing.
export const REQUEST_STATUS_REFRESH_MS = 5_000

// How often the Play now watch page asks again while the title is still preparing.
export const RELAY_PLAYBACK_REFRESH_MS = 1_000

// How long to wait before reopening the live stats stream after it fails. Polling covers the gap.
export const REQUEST_STATS_RETRY_MS = 5_000

// How long the live stats stream may go quiet before it counts as dropped. The server sends a
// heartbeat every 15 seconds, so this allows one to go missing.
export const REQUEST_STATS_STALL_MS = 30_000

// Seconds between speed history points, the span the speed graph always shows, and its ticks.
export const SPEED_HISTORY_STEP_SECONDS = 5
export const SPEED_GRAPH_SPAN_SECONDS = 600
export const SPEED_GRAPH_TICK_SECONDS = 120
