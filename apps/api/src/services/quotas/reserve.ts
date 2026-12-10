import { Code, ConnectError } from '@connectrpc/connect'
import { getHouseholdForUpdate } from '#/data/iam/household/get-household.js'
import { addReservedBytes } from '#/data/iam/household/update-household.js'
import { createUploadReservation } from '#/data/iam/upload-reservation/create-upload-reservation.js'
import type { DbOrTx } from '#/db/index.js'
import type { DiskUsage } from '#/lib/storage-gateway.js'
import type { ModuleContext } from '#/server/modules.js'

import { RESERVATION_TTL_MS, SHARED_LIBRARY_APPS } from './constants.js'
import { readCachedDisk } from './disk.js'
import { getInstanceRefusal, lockInstanceSettings } from './pool.js'
import { getCinemaLibraryRefusal } from './shared-library.js'
import type { Reservation, ReserveInput } from './types.js'

type Deps = Pick<ModuleContext, 'db' | 'apps' | 'gateway'>

/**
 * Holds sizeBytes against the payer's cap, the instance limit, and the free disk until the
 * upload finishes, is cancelled, or the sweeper expires it. Locks the instance settings row,
 * then the household, the same order late finishes use after their reservation.
 */
export async function reserveUpload(
  ctx: Deps,
  input: ReserveInput,
): Promise<Reservation> {
  if (input.sizeBytes <= 0n) {
    throw new ConnectError('size must be positive', Code.InvalidArgument)
  }
  const { billing } = input
  if (billing.kind === 'shared' && !SHARED_LIBRARY_APPS.includes(input.app)) {
    throw new ConnectError(
      `${input.app} has no shared library`,
      Code.InvalidArgument,
    )
  }
  const expiresAt = new Date(Date.now() + RESERVATION_TTL_MS)
  // Read before taking the lock, so a slow Gateway never holds up other uploads.
  const disk = await readCachedDisk(ctx.gateway)

  return ctx.db.transaction(async (tx) => {
    const settings = await lockInstanceSettings(tx)
    let householdId: string | null = null
    if (billing.kind === 'household') {
      householdId = billing.householdId
      const household = await getHouseholdForUpdate(tx, householdId)
      if (!household) {
        throw new ConnectError(
          'household has no allowance',
          Code.FailedPrecondition,
        )
      }
      if (!household.enabledApps.includes(input.app)) {
        throw new ConnectError(
          `${input.app} is not enabled for this household`,
          Code.FailedPrecondition,
        )
      }
      const committed = household.usedBytes + household.reservedBytes
      if (committed + input.sizeBytes > household.storageCapBytes) {
        throw full('household storage is full')
      }
    } else if (input.app === 'cinema') {
      // Only the Cinema library has a cap; Arcade's shared library is unlimited.
      const refusal = await getCinemaLibraryRefusal(ctx, tx, input.sizeBytes)
      if (refusal) {
        throw full(refusal)
      }
    }

    const refusal = await getInstanceRefusal(
      ctx,
      tx,
      settings,
      input.sizeBytes,
      disk,
    )
    if (refusal) {
      throw full(refusal)
    }

    if (householdId) {
      await addReservedBytes(tx, householdId, input.sizeBytes)
    }
    const reservationId = await createUploadReservation(tx, {
      householdId,
      userId: input.userId,
      app: input.app,
      bytes: input.sizeBytes,
      expiresAt,
    })
    return { reservationId, householdId, expiresAt }
  })
}

/**
 * Refuses a Cinema download's upload ticket unless it fits the shared Cinema library cap, the
 * instance limit, and the free disk. The job's estimate already counts as in flight, so only
 * the bytes the ticket asks for beyond it are checked.
 */
export async function checkDownloadUploadFits(
  ctx: Deps,
  input: { sizeBytes: bigint; estimateBytes: bigint },
): Promise<void> {
  const over = input.sizeBytes - input.estimateBytes
  const extraBytes = over > 0n ? over : 0n
  const disk = await readCachedDisk(ctx.gateway)
  await ctx.db.transaction(async (tx) => {
    const refusal = await getDownloadRefusal(ctx, tx, extraBytes, disk)
    if (refusal) {
      throw full(refusal)
    }
  })
}

/**
 * Why a Cinema download holding extraBytes more is refused, or null when it fits the shared
 * Cinema library cap, the instance limit, and the free disk. Locks the instance settings row
 * until tx ends, so downloads and uploads check one at a time.
 */
export async function getDownloadRefusal(
  ctx: Deps,
  tx: DbOrTx,
  extraBytes: bigint,
  disk: DiskUsage,
): Promise<string | null> {
  const settings = await lockInstanceSettings(tx)
  return (
    (await getCinemaLibraryRefusal(ctx, tx, extraBytes)) ??
    (await getInstanceRefusal(ctx, tx, settings, extraBytes, disk))
  )
}

function full(message: string): ConnectError {
  return new ConnectError(message, Code.ResourceExhausted)
}
