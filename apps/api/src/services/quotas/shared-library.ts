import { Code, ConnectError } from '@connectrpc/connect'
import { createInstanceSettingsIfMissing } from '#/data/iam/instance-settings/create-instance-settings.js'
import {
  getInstanceSettings,
  getInstanceSettingsForUpdate,
} from '#/data/iam/instance-settings/get-instance-settings.js'
import { setCinemaLibraryCapBytes } from '#/data/iam/instance-settings/update-instance-settings.js'
import { getSharedLibraryStoredBytes } from '#/data/iam/object-claim/get-object-claim.js'
import { getSharedLibraryReservedBytes } from '#/data/iam/upload-reservation/get-upload-reservation.js'
import type { DbOrTx } from '#/db/index.js'
import type { ModuleContext } from '#/server/modules.js'

import type { LibraryStorage } from './types.js'

type Deps = Pick<ModuleContext, 'db' | 'apps'>

/** The shared Cinema library's cap and usage. Usage is the sum of the three in-use parts. */
export async function getCinemaLibraryStorage(
  ctx: Deps,
): Promise<LibraryStorage> {
  const settings = await getInstanceSettings(ctx.db)
  return measure(ctx, ctx.db, settings?.cinemaLibraryCapBytes ?? null)
}

/** Sets or, with null, clears the shared Cinema library cap, and returns the new storage. */
export async function setCinemaLibraryCap(
  ctx: Deps,
  capBytes: bigint | null,
): Promise<LibraryStorage> {
  await setCinemaLibraryCapBytes(ctx.db, capBytes)
  return measure(ctx, ctx.db, capBytes)
}

/**
 * Fails with ResourceExhausted when holding sizeBytes more would pass the shared Cinema
 * library cap. Locks the instance settings row, so call it inside the transaction that
 * creates the reservation; parallel shared Cinema reservations then check one at a time.
 */
export async function checkCinemaLibraryFits(
  ctx: Deps,
  tx: DbOrTx,
  sizeBytes: bigint,
): Promise<void> {
  await createInstanceSettingsIfMissing(tx)
  const settings = await getInstanceSettingsForUpdate(tx)
  const capBytes = settings?.cinemaLibraryCapBytes ?? null
  if (capBytes === null) {
    return
  }
  const storage = await measure(ctx, tx, capBytes)
  if (storage.usedBytes + sizeBytes > capBytes) {
    throw new ConnectError(
      'Cinema library storage is full',
      Code.ResourceExhausted,
    )
  }
}

async function measure(
  ctx: Deps,
  db: DbOrTx,
  capBytes: bigint | null,
): Promise<LibraryStorage> {
  // One query at a time, since db may be a transaction's single client.
  const storedBytes = await getSharedLibraryStoredBytes(db, 'cinema')
  const handUploadsInFlightBytes = await getSharedLibraryReservedBytes(
    db,
    'cinema',
  )
  const downloadsInFlightBytes = await sumInFlight(ctx, db)
  return {
    capBytes,
    storedBytes,
    handUploadsInFlightBytes,
    downloadsInFlightBytes,
    usedBytes: storedBytes + handUploadsInFlightBytes + downloadsInFlightBytes,
  }
}

async function sumInFlight(ctx: Deps, db: DbOrTx): Promise<bigint> {
  let total = 0n
  for (const hooks of ctx.apps) {
    if (hooks.app === 'cinema' && hooks.sharedLibraryInFlightBytes) {
      total += await hooks.sharedLibraryInFlightBytes(db)
    }
  }
  return total
}
