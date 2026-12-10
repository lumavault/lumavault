import type { DiskUsage } from '#/lib/storage-gateway.js'

import {
  BYTES_PER_GB,
  DISK_WARNING_PERCENT_OF_DISK,
  DOWNLOADER_CONTACT_WINDOW_MS,
} from './constants.js'

function gb(bytes: bigint): string {
  return `${(Number(bytes) / BYTES_PER_GB).toFixed(1)} GB`
}

/**
 * Explains why the Gateway's disk needs attention, or returns null when it is fine. The warning
 * level is the reserve plus a share of the disk, so it scales with any NAS.
 */
export function diskProblem(usage: DiskUsage): string | null {
  const warning =
    usage.reserveBytes +
    (usage.totalBytes * DISK_WARNING_PERCENT_OF_DISK) / 100n
  if (usage.freeBytes >= warning) {
    return null
  }
  return (
    `free space ${gb(usage.freeBytes)} is below the warning level ${gb(warning)} ` +
    `(reserve ${gb(usage.reserveBytes)} plus ${DISK_WARNING_PERCENT_OF_DISK}% of ${gb(usage.totalBytes)})`
  )
}

export interface ContactClock {
  /** Notes that the downloader just reached the API. */
  record(): void
  /** Explains why the downloader counts as down, or returns null when it is fine. */
  problem(): string | null
}

/**
 * Tracks the downloader's last contact in memory. The clock starts at creation, so a freshly
 * started API gives the downloader a full window before reporting it down.
 */
export function createContactClock(
  now: () => number = Date.now,
  windowMs: number = DOWNLOADER_CONTACT_WINDOW_MS,
): ContactClock {
  let last = now()
  return {
    record() {
      last = now()
    },
    problem() {
      const silentMs = now() - last
      if (silentMs <= windowMs) {
        return null
      }
      const minutes = Math.floor(silentMs / 60_000)
      return `no contact from the downloader for ${minutes} minutes`
    },
  }
}

/** The API process's one downloader clock, fed by the downloader RPCs and read by the status check. */
export const downloaderContact = createContactClock()
