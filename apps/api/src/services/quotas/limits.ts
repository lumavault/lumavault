import { Code, ConnectError } from '@connectrpc/connect'
import { createInstanceSettingsIfMissing } from '#/data/iam/instance-settings/create-instance-settings.js'
import { getInstanceSettingsForUpdate } from '#/data/iam/instance-settings/get-instance-settings.js'
import { setInstanceStorageLimitBytes } from '#/data/iam/instance-settings/update-instance-settings.js'
import type { DbOrTx } from '#/db/index.js'
import type { DiskUsage } from '#/lib/storage-gateway.js'
import type { ModuleContext } from '#/server/modules.js'
import { recordAudit, type AuditActor } from '#/services/audit/index.js'

import { readDiskOrRefuse } from './disk.js'
import { getInstanceLimitCeilingBytes, getPoolUsedBytes } from './pool.js'
import type { Deps } from './shared-library.js'

/**
 * Sets the instance storage limit. Refused below pool usage or above the disk ceiling. Holds
 * the instance settings row lock that uploads take, so usage cannot grow while it checks.
 */
export async function setInstanceStorageLimit(
  ctx: Deps & Pick<ModuleContext, 'gateway'>,
  limitBytes: bigint,
  actor: AuditActor,
): Promise<void> {
  // Read before taking the lock, so a slow Gateway never holds up uploads.
  const disk = await readDiskOrRefuse(ctx)
  await ctx.db.transaction(async (tx) => {
    await createInstanceSettingsIfMissing(tx)
    const settings = await getInstanceSettingsForUpdate(tx)
    await storeInstanceStorageLimit(ctx, tx, limitBytes, disk)
    await recordAudit(tx, actor, {
      action: 'instance.storage_limit_set',
      targetType: 'instance',
      before: { limitBytes: settings?.storageLimitBytes ?? null },
      after: { limitBytes },
    })
  })
}

/**
 * Checks the limit against pool usage and the disk ceiling, then stores it. The caller holds
 * the instance settings row lock inside tx.
 */
export async function storeInstanceStorageLimit(
  ctx: Deps,
  tx: DbOrTx,
  limitBytes: bigint,
  disk: DiskUsage,
): Promise<void> {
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
