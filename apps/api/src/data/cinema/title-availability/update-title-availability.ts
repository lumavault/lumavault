import type { DbOrTx } from '#/db/index.js'
import { cinemaTitleAvailability } from '#/db/schemas/cinema/title-availability.js'
import { and, eq, lte } from 'drizzle-orm'

import type { AvailabilityCheck } from './types.js'

/**
 * Stores check answers. A yes or no replaces the last answer and its check time; an unknown
 * keeps both. Every check sets the title's next due time. Pass a transaction to store the
 * batch all or nothing. With dueBy, a title made due again after that time is left alone, so a
 * check that started before a source change cannot overwrite it.
 */
export async function updateTitleAvailability(
  db: DbOrTx,
  checks: AvailabilityCheck[],
  now: Date,
  options: { dueBy?: Date } = {},
): Promise<void> {
  for (const check of checks) {
    await db
      .update(cinemaTitleAvailability)
      .set(
        check.answer === 'unknown'
          ? { dueAt: check.dueAt }
          : { answer: check.answer, checkedAt: now, dueAt: check.dueAt },
      )
      .where(
        and(
          eq(cinemaTitleAvailability.kind, check.title.kind),
          eq(cinemaTitleAvailability.tmdbId, check.title.tmdbId),
          options.dueBy
            ? lte(cinemaTitleAvailability.dueAt, options.dueBy)
            : undefined,
        ),
      )
  }
}

/**
 * Makes every title whose last answer was this one due now, keeping the answer until it is
 * checked again. Used when the set of enabled sources changes.
 */
export async function makeTitlesDue(
  db: DbOrTx,
  answer: 'yes' | 'no',
  now: Date,
): Promise<void> {
  await db
    .update(cinemaTitleAvailability)
    .set({ dueAt: now })
    .where(eq(cinemaTitleAvailability.answer, answer))
}
