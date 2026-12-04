import { Code, ConnectError } from '@connectrpc/connect'
import { createInstanceSettingsIfMissing } from '#/data/iam/instance-settings/create-instance-settings.js'
import { getInstanceSettingsForUpdate } from '#/data/iam/instance-settings/get-instance-settings.js'
import { setInstanceStorageLimitBytes } from '#/data/iam/instance-settings/update-instance-settings.js'
import type { DiskUsage } from '#/lib/storage-gateway.js'
import type { ModuleContext } from '#/server/modules.js'

import { getInstanceLimitCeilingBytes, getPoolUsedBytes } from './pool.js'
import type { Deps } from './shared-library.js'

/**
 * Sets the instance storage limit. Refused below pool usage or above the disk ceiling. Holds
 * the instance settings row lock that uploads take, so usage cannot grow while it checks.
 */
export async function setInstanceStorageLimit(
  ctx: Deps & Pick<ModuleContext, 'gateway'>,
  limitBytes: bigint,
): Promise<void> {
  // Read before taking the lock, so a slow Gateway never holds up uploads.
  const disk = await readDiskOrRefuse(ctx)
  await ctx.db.transaction(async (tx) => {
    await createInstanceSettingsIfMissing(tx)
    await getInstanceSettingsForUpdate(tx)
    const poolUsedBytes = await getPoolUsedBytes(ctx, tx)
    if (limitBytes < poolUsedBytes) {
      throw new ConnectError(
        `limit is below pool usage of ${poolUsedBytes} bytes`,
        Code.FailedPrecondition,
      )
    }
    const ceilingBytes = getInstanceLimitCeilingBytes(poolUsedBytes, disk)
    if (limitBytes > ceilingBytes) {
      throw new ConnectError(
        `limit is above the disk ceiling of ${ceilingBytes} bytes`,
        Code.FailedPrecondition,
      )
    }
    await setInstanceStorageLimitBytes(tx, limitBytes)
  })
}

/** Fails with FailedPrecondition when capBytes is below the bytes something already holds. */
export function refuseCapBelowHeld(
  capBytes: bigint,
  heldBytes: bigint,
  holder: string,
): void {
  if (capBytes < heldBytes) {
    throw new ConnectError(
      `cap is below the ${heldBytes} bytes the ${holder} holds`,
      Code.FailedPrecondition,
    )
  }
}

async function readDiskOrRefuse(
  ctx: Pick<ModuleContext, 'gateway'>,
): Promise<DiskUsage> {
  try {
    return await ctx.gateway.getDiskUsage()
  } catch (err) {
    console.warn('instance limit: Gateway disk usage unavailable', err)
    throw new ConnectError(
      'the Gateway cannot be reached to check free disk space',
      Code.Unavailable,
    )
  }
}
