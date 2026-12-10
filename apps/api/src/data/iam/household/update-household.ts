import { minusFloor, plus } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { iamHouseholds } from '#/db/schemas/iam.js'
import { log } from '#/lib/logger.js'
import { eq, sql, type SQL } from 'drizzle-orm'

import type { AllowancePatch, Household } from './types.js'

/** Holds more bytes against the household's cap. */
export async function addReservedBytes(
  db: DbOrTx,
  householdId: string,
  bytes: bigint,
): Promise<void> {
  await db
    .update(iamHouseholds)
    .set({ reservedBytes: plus(iamHouseholds.reservedBytes, bytes) })
    .where(eq(iamHouseholds.householdId, householdId))
}

/** Gives back held bytes, never going below zero. A refund larger than the hold is logged. */
export async function subtractReservedBytes(
  db: DbOrTx,
  householdId: string,
  bytes: bigint,
): Promise<void> {
  await refundBytes(db, householdId, { reservedBytes: bytes })
}

/** Bills more bytes to the household. */
export async function addUsedBytes(
  db: DbOrTx,
  householdId: string,
  bytes: bigint,
): Promise<void> {
  await db
    .update(iamHouseholds)
    .set({ usedBytes: plus(iamHouseholds.usedBytes, bytes) })
    .where(eq(iamHouseholds.householdId, householdId))
}

/** Refunds billed bytes, never going below zero. A refund larger than the usage is logged. */
export async function subtractUsedBytes(
  db: DbOrTx,
  householdId: string,
  bytes: bigint,
): Promise<void> {
  await refundBytes(db, householdId, { usedBytes: bytes })
}

/**
 * Turns a reservation into billed usage in one statement. heldBytes is what the reservation
 * held (the size the client asked for); billedBytes is the object's real size on the Gateway,
 * which can be smaller, so the difference goes back to the household.
 */
export async function settleReservedBytes(
  db: DbOrTx,
  householdId: string,
  input: { heldBytes: bigint; billedBytes: bigint },
): Promise<void> {
  await refundBytes(
    db,
    householdId,
    { reservedBytes: input.heldBytes },
    { usedBytes: plus(iamHouseholds.usedBytes, input.billedBytes) },
  )
}

/** Changes the given allowance fields. Null when the household does not exist. */
export async function updateHouseholdAllowance(
  db: DbOrTx,
  householdId: string,
  patch: AllowancePatch,
): Promise<Household | null> {
  const [row] = await db
    .update(iamHouseholds)
    .set(patch)
    .where(eq(iamHouseholds.householdId, householdId))
    .returning()
  return row ?? null
}

type UsageCounter = 'usedBytes' | 'reservedBytes'

const COUNTER_LOG_NAME: Record<UsageCounter, string> = {
  usedBytes: 'used',
  reservedBytes: 'reserved',
}

/**
 * Subtracts refunds from the household's counters, flooring each at zero, plus any other
 * changes in also. The floor would hide a refund bug, so the counters are read under the row
 * lock in the same statement and a refund larger than its counter is logged.
 */
async function refundBytes(
  db: DbOrTx,
  householdId: string,
  refunds: Partial<Record<UsageCounter, bigint>>,
  also: Partial<Record<UsageCounter, SQL>> = {},
): Promise<void> {
  // Aliased so the update's own counter columns stay unambiguous next to this row.
  const before = db.$with('before').as(
    db
      .select({
        usedBytes: sql<string>`${iamHouseholds.usedBytes}`.as(
          'before_used_bytes',
        ),
        reservedBytes: sql<string>`${iamHouseholds.reservedBytes}`.as(
          'before_reserved_bytes',
        ),
      })
      .from(iamHouseholds)
      .where(eq(iamHouseholds.householdId, householdId))
      .for('update'),
  )
  const set = { ...also }
  for (const [counter, bytes] of refundEntries(refunds)) {
    set[counter] = minusFloor(iamHouseholds[counter], bytes)
  }
  const [row] = await db
    .with(before)
    .update(iamHouseholds)
    .set(set)
    .from(before)
    .where(eq(iamHouseholds.householdId, householdId))
    .returning({
      usedBytes: before.usedBytes,
      reservedBytes: before.reservedBytes,
    })
  if (!row) {
    return
  }
  for (const [counter, bytes] of refundEntries(refunds)) {
    const counterBytes = BigInt(row[counter])
    if (bytes > counterBytes) {
      log().warn(
        {
          household_id: householdId,
          counter: COUNTER_LOG_NAME[counter],
          counter_bytes: counterBytes,
          refund_bytes: bytes,
        },
        'household usage refund below zero',
      )
    }
  }
}

function refundEntries(
  refunds: Partial<Record<UsageCounter, bigint>>,
): [UsageCounter, bigint][] {
  return Object.entries(refunds) as [UsageCounter, bigint][]
}
