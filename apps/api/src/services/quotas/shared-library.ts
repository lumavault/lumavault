import { createInstanceSettingsIfMissing } from '#/data/iam/instance-settings/create-instance-settings.js'
import { getInstanceSettingsForUpdate } from '#/data/iam/instance-settings/get-instance-settings.js'
import { getSharedLibraryStoredBytes } from '#/data/iam/object-claim/get-object-claim.js'
import { getSharedLibraryCapBytes } from '#/data/iam/shared-library-cap/get-shared-library-cap.js'
import { setSharedLibraryCapBytes } from '#/data/iam/shared-library-cap/update-shared-library-cap.js'
import { getSharedLibraryReservedBytes } from '#/data/iam/upload-reservation/get-upload-reservation.js'
import type { DbOrTx } from '#/db/index.js'
import type { IamApp } from '#/iam/constants.js'
import type { ModuleContext } from '#/server/modules.js'
import { recordAudit, type AuditActor } from '#/services/audit/index.js'

import { refuseCapBelowHeld } from './limits.js'
import type { LibraryStorage } from './types.js'

export type Deps = Pick<ModuleContext, 'db' | 'apps'>

/** The shared Cinema library's cap and usage. Usage is the sum of the three in-use parts. */
export async function getCinemaLibraryStorage(
  ctx: Deps,
): Promise<LibraryStorage> {
  const capBytes = await getSharedLibraryCapBytes(ctx.db, 'cinema')
  return measureSharedLibrary(ctx, ctx.db, 'cinema', capBytes)
}

/**
 * Sets or, with null, clears the shared Cinema library cap, and returns the new storage.
 * Unchecked, for the old Cinema Sources RPC until the Admin Storage page replaces it.
 */
export async function setCinemaLibraryCap(
  ctx: Deps,
  capBytes: bigint | null,
  actor: AuditActor,
): Promise<LibraryStorage> {
  await ctx.db.transaction(async (tx) => {
    const before = await getSharedLibraryCapBytes(tx, 'cinema')
    await setSharedLibraryCapBytes(tx, 'cinema', capBytes)
    await recordAudit(tx, actor, {
      action: 'instance.library_cap_set',
      targetType: 'app',
      targetId: 'cinema',
      before: { capBytes: before },
      after: { capBytes },
    })
  })
  return measureSharedLibrary(ctx, ctx.db, 'cinema', capBytes)
}

/**
 * Sets or, with null, clears an app's shared library cap, and returns the new storage.
 * Refused below what the library holds. Holds the instance settings row lock that shared
 * reservations take, so usage cannot grow while it checks.
 */
export async function setSharedLibraryCap(
  ctx: Deps,
  app: IamApp,
  capBytes: bigint | null,
  actor: AuditActor,
): Promise<LibraryStorage> {
  return ctx.db.transaction(async (tx) => {
    await createInstanceSettingsIfMissing(tx)
    await getInstanceSettingsForUpdate(tx)
    const storage = await measureSharedLibrary(ctx, tx, app, capBytes)
    if (capBytes !== null) {
      refuseCapBelowHeld(capBytes, storage.usedBytes, 'library')
    }
    const before = await getSharedLibraryCapBytes(tx, app)
    await setSharedLibraryCapBytes(tx, app, capBytes)
    await recordAudit(tx, actor, {
      action: 'instance.library_cap_set',
      targetType: 'app',
      targetId: app,
      before: { capBytes: before },
      after: { capBytes },
    })
    return storage
  })
}

/**
 * Why holding sizeBytes more in the shared Cinema library is refused, or null when it fits
 * its cap. Call with the instance settings row locked, so shared Cinema uploads check one at
 * a time.
 */
export async function getCinemaLibraryRefusal(
  ctx: Deps,
  tx: DbOrTx,
  sizeBytes: bigint,
): Promise<string | null> {
  const capBytes = await getSharedLibraryCapBytes(tx, 'cinema')
  if (capBytes === null) {
    return null
  }
  const storage = await measureSharedLibrary(ctx, tx, 'cinema', capBytes)
  return storage.usedBytes + sizeBytes > capBytes
    ? 'Cinema library storage is full'
    : null
}

/** An app's shared library usage against capBytes, which may be null for no cap. */
export async function measureSharedLibrary(
  ctx: Deps,
  db: DbOrTx,
  app: IamApp,
  capBytes: bigint | null,
): Promise<LibraryStorage> {
  // One query at a time, since db may be a transaction's single client.
  const storedBytes = await getSharedLibraryStoredBytes(db, app)
  const handUploadsInFlightBytes = await getSharedLibraryReservedBytes(db, app)
  const downloadsInFlightBytes = await sumInFlight(ctx, db, app)
  return {
    capBytes,
    storedBytes,
    handUploadsInFlightBytes,
    downloadsInFlightBytes,
    usedBytes: storedBytes + handUploadsInFlightBytes + downloadsInFlightBytes,
  }
}

async function sumInFlight(
  ctx: Deps,
  db: DbOrTx,
  app: IamApp,
): Promise<bigint> {
  let total = 0n
  for (const hooks of ctx.apps) {
    if (hooks.app === app && hooks.sharedLibraryInFlightBytes) {
      total += await hooks.sharedLibraryInFlightBytes(db)
    }
  }
  return total
}
