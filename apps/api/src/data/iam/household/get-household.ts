import { isHouseholdRole } from '#/auth/role-checks.js'
import type { Organization } from '#/data/auth/organization/types.js'
import { keysetAfter, keysetOrder, type PageCursor } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { member, organization } from '#/db/schemas/auth.js'
import { iamHouseholds } from '#/db/schemas/iam.js'
import { eq, inArray, sum } from 'drizzle-orm'

import type { Household, HouseholdMembership } from './types.js'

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

/** A page of households in creation order, each with its organization row. */
export async function getHouseholdPage(
  db: DbOrTx,
  page: { after?: PageCursor; limit: number },
): Promise<{ organization: Organization; household: Household }[]> {
  return db
    .select({ organization, household: iamHouseholds })
    .from(iamHouseholds)
    .innerJoin(organization, eq(organization.id, iamHouseholds.householdId))
    .where(
      page.after
        ? keysetAfter(organization.createdAt, organization.id, page.after)
        : undefined,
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
