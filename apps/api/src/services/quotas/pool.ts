import { getHouseholdsHeldBytes } from '#/data/iam/household/get-household.js'
import type { DbOrTx } from '#/db/index.js'
import type { DiskUsage } from '#/lib/storage-gateway.js'

import { SHARED_LIBRARY_APPS } from './constants.js'
import { measureSharedLibrary, type Deps } from './shared-library.js'

/**
 * Billed bytes drawn from the instance pool: every household's used and reserved bytes, plus
 * every shared library's stored, reserved, and in-flight bytes.
 */
export async function getPoolUsedBytes(ctx: Deps, db: DbOrTx): Promise<bigint> {
  // One query at a time, since db may be a transaction's single client.
  let total = await getHouseholdsHeldBytes(db)
  for (const app of SHARED_LIBRARY_APPS) {
    total += (await measureSharedLibrary(ctx, db, app, null)).usedBytes
  }
  return total
}

/**
 * The highest instance limit the disk allows today: pool usage plus the free space above the
 * Gateway's reserve. Never below pool usage, so a full disk leaves no headroom rather than an
 * impossible range.
 */
export function getInstanceLimitCeilingBytes(
  poolUsedBytes: bigint,
  disk: Pick<DiskUsage, 'freeBytes' | 'reserveBytes'>,
): bigint {
  const headroom = disk.freeBytes - disk.reserveBytes
  return poolUsedBytes + (headroom > 0n ? headroom : 0n)
}
