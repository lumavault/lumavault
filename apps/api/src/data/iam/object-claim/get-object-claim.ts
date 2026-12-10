import type { DbOrTx } from '#/db/index.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import type { IamApp } from '#/iam/constants.js'
import { and, eq, inArray, isNull, sum } from 'drizzle-orm'

import type { ObjectClaim } from './types.js'

/** The claim on an object, released or not. */
export async function getObjectClaim(
  db: DbOrTx,
  objectId: string,
): Promise<ObjectClaim | null> {
  const [claim] = await db
    .select()
    .from(iamObjectClaims)
    .where(eq(iamObjectClaims.objectId, objectId))
  return claim ?? null
}

/** Which of the given objects have a claim that has not been released. */
export async function getActivelyClaimedObjectIds(
  db: DbOrTx,
  objectIds: string[],
): Promise<Set<string>> {
  if (objectIds.length === 0) {
    return new Set()
  }
  const rows = await db
    .select({ objectId: iamObjectClaims.objectId })
    .from(iamObjectClaims)
    .where(
      and(
        inArray(iamObjectClaims.objectId, objectIds),
        isNull(iamObjectClaims.releasedAt),
      ),
    )
  return new Set(rows.map((r) => r.objectId))
}

/** The claim on an object that has not been released. */
export async function getActiveObjectClaim(
  db: DbOrTx,
  objectId: string,
): Promise<ObjectClaim | null> {
  const [claim] = await db
    .select()
    .from(iamObjectClaims)
    .where(
      and(
        eq(iamObjectClaims.objectId, objectId),
        isNull(iamObjectClaims.releasedAt),
      ),
    )
  return claim ?? null
}

/** The unreleased claim on an object, locked until the transaction ends. */
export async function getActiveObjectClaimForUpdate(
  db: DbOrTx,
  objectId: string,
): Promise<ObjectClaim | null> {
  const [claim] = await db
    .select()
    .from(iamObjectClaims)
    .where(
      and(
        eq(iamObjectClaims.objectId, objectId),
        isNull(iamObjectClaims.releasedAt),
      ),
    )
    .for('update')
  return claim ?? null
}

/** Total size of an app's unreleased shared library objects, which bill no household. */
export async function getSharedLibraryStoredBytes(
  db: DbOrTx,
  app: IamApp,
): Promise<bigint> {
  const [row] = await db
    .select({ bytes: sum(iamObjectClaims.bytes) })
    .from(iamObjectClaims)
    .where(
      and(
        eq(iamObjectClaims.app, app),
        isNull(iamObjectClaims.householdId),
        isNull(iamObjectClaims.releasedAt),
      ),
    )
  return BigInt(row?.bytes ?? 0)
}
