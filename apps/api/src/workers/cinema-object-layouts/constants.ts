// How often the sweep looks for stored fMP4s without a saved layout, so a finished download
// gets one within a minute.
export const LAYOUT_SWEEP_INTERVAL_MS = 30_000

// Objects parsed per pass, so a pass over a large backlog stays short.
export const LAYOUT_SWEEP_BATCH_SIZE = 20
