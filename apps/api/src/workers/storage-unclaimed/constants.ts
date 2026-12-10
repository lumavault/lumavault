const HOUR_MS = 60 * 60 * 1000

// How often the sweep looks for unclaimed objects.
export const UNCLAIMED_SWEEP_INTERVAL_MS = HOUR_MS

// An object this old with no live claim is abandoned. It outlasts the 36-hour finish deadline,
// so no finish can still claim an object the sweep deletes.
export const UNCLAIMED_GRACE_MS = 48 * HOUR_MS

// The largest page the Gateway serves, so a pass makes as few listing calls as it can.
export const UNCLAIMED_LIST_PAGE_SIZE = 200
