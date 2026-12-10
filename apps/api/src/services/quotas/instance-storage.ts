import { getAllHouseholds } from '#/data/iam/household/get-household.js'
import { getInstanceSettings } from '#/data/iam/instance-settings/get-instance-settings.js'
import { getSharedLibraryCapBytes } from '#/data/iam/shared-library-cap/get-shared-library-cap.js'
import type { DiskUsage } from '#/lib/storage-gateway.js'
import type { ModuleContext } from '#/server/modules.js'

import { SHARED_LIBRARY_APPS } from './constants.js'
import { warnDiskUnavailable } from './disk.js'
import { getInstanceLimitCeilingBytes, getPoolUsedBytes } from './pool.js'
import { measureSharedLibrary, type Deps } from './shared-library.js'
import type { InstanceStorage } from './types.js'

/**
 * The whole instance storage picture for the Super-Admin. Database numbers always come back;
 * disk is null when the Gateway cannot be reached.
 */
export async function getInstanceStorage(
  ctx: Deps & Pick<ModuleContext, 'gateway'>,
): Promise<InstanceStorage> {
  const [settings, rows, disk] = await Promise.all([
    getInstanceSettings(ctx.db),
    getAllHouseholds(ctx.db),
    readDisk(ctx),
  ])
  const households = rows.map(({ organization, household }) => ({
    householdId: household.householdId,
    name: organization.name,
    capBytes: household.storageCapBytes,
    usedBytes: household.usedBytes,
    reservedBytes: household.reservedBytes,
  }))
  const sharedLibraries = await Promise.all(
    SHARED_LIBRARY_APPS.map(async (app) => ({
      app,
      ...(await measureSharedLibrary(
        ctx,
        ctx.db,
        app,
        await getSharedLibraryCapBytes(ctx.db, app),
      )),
    })),
  )

  // Summed from the rows above rather than read again, so the total always matches them.
  let poolUsedBytes = 0n
  for (const h of households) {
    poolUsedBytes += h.usedBytes + h.reservedBytes
  }
  for (const l of sharedLibraries) {
    poolUsedBytes += l.usedBytes
  }

  const limitBytes = settings?.storageLimitBytes ?? null
  const left = limitBytes === null ? null : limitBytes - poolUsedBytes
  const ceilingBytes = disk
    ? getInstanceLimitCeilingBytes(poolUsedBytes, disk)
    : null
  return {
    limitBytes,
    poolUsedBytes,
    poolRemainingBytes: left === null ? null : left > 0n ? left : 0n,
    disk:
      disk && ceilingBytes !== null
        ? {
            ...disk,
            ceilingBytes,
            holdsLimit: limitBytes === null ? null : limitBytes <= ceilingBytes,
          }
        : null,
    households,
    sharedLibraries,
  }
}

/** The highest instance limit the disk allows today, or null when the Gateway cannot be reached. */
export async function getInstanceLimitCeiling(
  ctx: Deps & Pick<ModuleContext, 'gateway'>,
): Promise<bigint | null> {
  const disk = await readDisk(ctx)
  if (!disk) return null
  return getInstanceLimitCeilingBytes(await getPoolUsedBytes(ctx, ctx.db), disk)
}

async function readDisk(
  ctx: Pick<ModuleContext, 'gateway'>,
): Promise<DiskUsage | null> {
  try {
    return await ctx.gateway.getDiskUsage()
  } catch (err) {
    warnDiskUnavailable('instance storage: Gateway disk usage unavailable', err)
    return null
  }
}
