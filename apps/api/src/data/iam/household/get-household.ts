import { HOUSEHOLD_OWNER_ROLE } from '#/auth/constants.js'
import { isHouseholdRole } from '#/auth/role-checks.js'
import type { Organization } from '#/data/auth/organization/types.js'
import {
  keysetAfter,
  keysetOrder,
  likeContains,
  type PageCursor,
} from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { member, organization, user } from '#/db/schemas/auth.js'
import {
  iamHouseholds,
  iamObjectClaims,
  iamUploadReservations,
} from '#/db/schemas/iam.js'
import { and, eq, exists, ilike, isNull, ne, or, sql, sum } from 'drizzle-orm'

import type {
  Household,
  HouseholdMembership,
  HouseholdUsageDrift,
} from './types.js'

/** A user's one household, read from membership rather than the session, so it is always current. */
export async function getHouseholdByUserId(
  db: DbOrTx,
  userId: string,
): Promise<HouseholdMembership | null> {
  const [row] = await db
    .select({
      householdId: member.organizationId,
      role: member.role,
      enabledApps: iamHouseholds.enabledApps,
    })
    .from(member)
    .leftJoin(
      iamHouseholds,
      eq(iamHouseholds.householdId, member.organizationId),
    )
    .where(eq(member.userId, userId))
    .limit(1)
  if (!row || !isHouseholdRole(row.role)) {
    return null
  }
  return {
    householdId: row.householdId,
    role: row.role,
    enabledApps: row.enabledApps ?? [],
  }
}

/** A household row, or null when it has no allowance row. */
export async function getHouseholdById(
  db: DbOrTx,
  householdId: string,
): Promise<Household | null> {
  const [household] = await db
    .select()
    .from(iamHouseholds)
    .where(eq(iamHouseholds.householdId, householdId))
  return household ?? null
}

/** A household row, locked until the transaction ends. Null when it does not exist. */
export async function getHouseholdForUpdate(
  db: DbOrTx,
  householdId: string,
): Promise<Household | null> {
  const [household] = await db
    .select()
    .from(iamHouseholds)
    .where(eq(iamHouseholds.householdId, householdId))
    .for('update')
  return household ?? null
}

/** Used and reserved bytes, each summed across every household. */
export async function getHouseholdsBytes(
  db: DbOrTx,
): Promise<{ usedBytes: bigint; reservedBytes: bigint }> {
  const [row] = await db
    .select({
      used: sum(iamHouseholds.usedBytes),
      reserved: sum(iamHouseholds.reservedBytes),
    })
    .from(iamHouseholds)
  return {
    usedBytes: BigInt(row?.used ?? 0),
    reservedBytes: BigInt(row?.reserved ?? 0),
  }
}

/**
 * A page of households in creation order, each with its organization row. query matches part
 * of the household name or its Owner's name or email, ignoring case.
 */
export async function getHouseholdPage(
  db: DbOrTx,
  page: { query?: string; after?: PageCursor; limit: number },
): Promise<{ organization: Organization; household: Household }[]> {
  const pattern = page.query ? likeContains(page.query) : undefined
  return db
    .select({ organization, household: iamHouseholds })
    .from(iamHouseholds)
    .innerJoin(organization, eq(organization.id, iamHouseholds.householdId))
    .where(
      and(
        pattern
          ? or(
              ilike(organization.name, pattern),
              exists(
                db
                  .select({ id: member.id })
                  .from(member)
                  .innerJoin(user, eq(user.id, member.userId))
                  .where(
                    and(
                      eq(member.organizationId, organization.id),
                      eq(member.role, HOUSEHOLD_OWNER_ROLE),
                      or(ilike(user.name, pattern), ilike(user.email, pattern)),
                    ),
                  ),
              ),
            )
          : undefined,
        page.after
          ? keysetAfter(organization.createdAt, organization.id, page.after)
          : undefined,
      ),
    )
    .orderBy(...keysetOrder(organization.createdAt, organization.id))
    .limit(page.limit)
}

/** Every household in creation order, each with its organization row. */
export async function getAllHouseholds(
  db: DbOrTx,
): Promise<{ organization: Organization; household: Household }[]> {
  return db
    .select({ organization, household: iamHouseholds })
    .from(iamHouseholds)
    .innerJoin(organization, eq(organization.id, iamHouseholds.householdId))
    .orderBy(...keysetOrder(organization.createdAt, organization.id))
}

/**
 * Households whose used bytes differ from the sum of their active claims, or whose reserved
 * bytes differ from the sum of their pending reservations. One statement reads one snapshot,
 * and every counter change commits with its claim or reservation, so an upload in flight
 * never shows as drift.
 */
export async function getHouseholdUsageDrift(
  db: DbOrTx,
): Promise<HouseholdUsageDrift[]> {
  const claims = db
    .select({
      householdId: iamObjectClaims.householdId,
      bytes: sum(iamObjectClaims.bytes).as('claimed_bytes'),
    })
    .from(iamObjectClaims)
    .where(isNull(iamObjectClaims.releasedAt))
    .groupBy(iamObjectClaims.householdId)
    .as('claims')
  const reservations = db
    .select({
      householdId: iamUploadReservations.householdId,
      bytes: sum(iamUploadReservations.bytes).as('pending_bytes'),
    })
    .from(iamUploadReservations)
    .where(eq(iamUploadReservations.status, 'pending'))
    .groupBy(iamUploadReservations.householdId)
    .as('reservations')
  const claimedBytes = sql<string>`coalesce(${claims.bytes}, 0)`
  const pendingBytes = sql<string>`coalesce(${reservations.bytes}, 0)`
  const rows = await db
    .select({
      householdId: iamHouseholds.householdId,
      usedBytes: iamHouseholds.usedBytes,
      claimedBytes,
      reservedBytes: iamHouseholds.reservedBytes,
      pendingBytes,
    })
    .from(iamHouseholds)
    .leftJoin(claims, eq(claims.householdId, iamHouseholds.householdId))
    .leftJoin(
      reservations,
      eq(reservations.householdId, iamHouseholds.householdId),
    )
    .where(
      or(
        ne(iamHouseholds.usedBytes, claimedBytes),
        ne(iamHouseholds.reservedBytes, pendingBytes),
      ),
    )
    .orderBy(iamHouseholds.householdId)
  return rows.map((r) => ({
    ...r,
    claimedBytes: BigInt(r.claimedBytes),
    pendingBytes: BigInt(r.pendingBytes),
  }))
}
