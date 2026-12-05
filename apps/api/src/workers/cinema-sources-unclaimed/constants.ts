const HOUR_MS = 60 * 60 * 1000

// How often the sweep looks for unclaimed Cinema objects.
export const UNCLAIMED_SWEEP_INTERVAL_MS = HOUR_MS

// An object this old with no claim is abandoned. It outlasts a 24-hour upload reservation, since
// the object is committed after its reservation starts and must be claimed before it ends.
export const UNCLAIMED_GRACE_MS = 24 * HOUR_MS
