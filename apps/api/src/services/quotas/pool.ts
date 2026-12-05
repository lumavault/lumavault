import { getHouseholdsBytes } from '#/data/iam/household/get-household.js'
import { createInstanceSettingsIfMissing } from '#/data/iam/instance-settings/create-instance-settings.js'
import { getInstanceSettingsForUpdate } from '#/data/iam/instance-settings/get-instance-settings.js'
import type { InstanceSettings } from '#/data/iam/instance-settings/types.js'
import type { DbOrTx } from '#/db/index.js'
import type { DiskUsage } from '#/lib/storage-gateway.js'

import { SHARED_LIBRARY_APPS } from './constants.js'
import { measureSharedLibrary, type Deps } from './shared-library.js'

/**
 * Billed bytes drawn from the instance pool: every household's used and reserved bytes, plus
 * every shared library's stored, reserved, and in-flight bytes.
 */
export async function getPoolUsedBytes(ctx: Deps, db: DbOrTx): Promise<bigint> {
  return (await measurePool(ctx, db)).usedBytes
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

/**
 * Locks the instance settings row until the transaction ends, creating it first if missing.
 * Every upload check takes this lock, so parallel uploads cannot claim the same room.
 */
export async function lockInstanceSettings(
  tx: DbOrTx,
): Promise<InstanceSettings> {
  await createInstanceSettingsIfMissing(tx)
  return (await getInstanceSettingsForUpdate(tx))!
}

/**
 * Why holding extraBytes more is refused, or null when it fits. Pool usage plus extraBytes must
 * stay within the instance limit, when one is set. With a disk report, everything in flight
 * plus extraBytes must also leave the Gateway's reserve free. Call with the settings row locked.
 */
export async function getInstanceRefusal(
  ctx: Deps,
  tx: DbOrTx,
  settings: InstanceSettings,
  extraBytes: bigint,
  disk: DiskUsage | null,
): Promise<string | null> {
  const limitBytes = settings.storageLimitBytes
  if (limitBytes === null && !disk) {
    return null
  }
  const pool = await measurePool(ctx, tx)
  if (limitBytes !== null && pool.usedBytes + extraBytes > limitBytes) {
    return 'instance storage is full'
  }
  if (
    disk &&
    disk.freeBytes - pool.inFlightBytes - extraBytes < disk.reserveBytes
  ) {
    return 'not enough free disk space'
  }
  return null
}

/**
 * Pool usage, and the part of it promised to uploads and downloads that are not on disk yet,
 * which the Gateway's free space does not reflect.
 */
async function measurePool(
  ctx: Deps,
  db: DbOrTx,
): Promise<{ usedBytes: bigint; inFlightBytes: bigint }> {
  // One query at a time, since db may be a transaction's single client.
  const households = await getHouseholdsBytes(db)
  let usedBytes = households.usedBytes + households.reservedBytes
  let inFlightBytes = households.reservedBytes
  for (const app of SHARED_LIBRARY_APPS) {
    const library = await measureSharedLibrary(ctx, db, app, null)
    usedBytes += library.usedBytes
    inFlightBytes +=
      library.handUploadsInFlightBytes + library.downloadsInFlightBytes
  }
  return { usedBytes, inFlightBytes }
}
