import type { IamApp } from '#/iam/constants.js'

import type { Billing } from './types.js'

// Storage Namespace enum values from proto/lumavault/v1/storage.proto, one per app.
export const APP_NAMESPACE: Record<IamApp, number> = {
  photos: 1,
  cinema: 2,
  arcade: 3,
}

// Only these apps have an instance-wide shared library curated by the Super-Admin.
export const SHARED_LIBRARY_APPS: readonly IamApp[] = ['cinema', 'arcade']

// Apps with a finish call that claims the object, per billing kind. PrepareUpload refuses
// every other upload, since nothing would ever bill or delete it. Add an app once it has one.
export const CLAIMABLE_UPLOAD_APPS: Record<Billing['kind'], readonly IamApp[]> = {
  household: [],
  shared: ['cinema'],
}

const HOUR_MS = 60 * 60 * 1000

// A reservation lives as long as its upload ticket.
export const RESERVATION_TTL_MS = 24 * HOUR_MS

// No finish claims an object committed longer ago than this. It stays well under the 48 hours
// after which the storage-unclaimed worker deletes unclaimed objects, so a finish never races it.
export const FINISH_DEADLINE_MS = 36 * HOUR_MS

// The sweeper expires at most this many reservations per transaction.
export const SWEEP_BATCH_SIZE = 500

// Upload checks reuse a Gateway disk report for this long.
export const DISK_REPORT_CACHE_MS = 5_000

// A Gateway that stays down would log a disk warning on every upload check, so each warning
// is written at most once per interval, with a count of the ones held back.
export const DISK_WARNING_INTERVAL_MS = 5 * 60_000
