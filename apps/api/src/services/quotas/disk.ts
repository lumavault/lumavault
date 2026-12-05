import { Code, ConnectError } from '@connectrpc/connect'
import type { DiskUsage, StorageGateway } from '#/lib/storage-gateway.js'
import type { ModuleContext } from '#/server/modules.js'

import { DISK_REPORT_CACHE_MS } from './constants.js'

const cached = new WeakMap<StorageGateway, { disk: DiskUsage; at: number }>()

/**
 * The Gateway's disk report, read fresh. Fails with Unavailable when the Gateway cannot be
 * reached, since no limit or upload can be checked against an unknown disk.
 */
export async function readDiskOrRefuse(
  ctx: Pick<ModuleContext, 'gateway'>,
): Promise<DiskUsage> {
  try {
    return await ctx.gateway.getDiskUsage()
  } catch (err) {
    console.warn('quotas: Gateway disk usage unavailable', err)
    throw new ConnectError(
      'the Gateway cannot be reached to check free disk space',
      Code.Unavailable,
    )
  }
}

/** Like readDiskOrRefuse, but reuses a report a few seconds old so upload bursts do not flood the Gateway. */
export async function readCachedDisk(
  gateway: StorageGateway,
): Promise<DiskUsage> {
  const hit = cached.get(gateway)
  if (hit && Date.now() - hit.at < DISK_REPORT_CACHE_MS) {
    return hit.disk
  }
  const disk = await readDiskOrRefuse({ gateway })
  cached.set(gateway, { disk, at: Date.now() })
  return disk
}
