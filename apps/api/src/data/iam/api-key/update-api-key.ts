import type { DbOrTx } from '#/db/index.js'
import { iamApiKeys } from '#/db/schemas/iam.js'
import { and, eq, isNull, lt, or } from 'drizzle-orm'

/**
 * Records that a key was used now, unless it was already recorded after staleBefore. The
 * condition keeps a busy key from writing its row on every request.
 */
export async function touchApiKeyLastUsed(
  db: DbOrTx,
  apiKeyId: string,
  now: Date,
  staleBefore: Date,
): Promise<void> {
  await db
    .update(iamApiKeys)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(iamApiKeys.id, apiKeyId),
        or(
          isNull(iamApiKeys.lastUsedAt),
          lt(iamApiKeys.lastUsedAt, staleBefore),
        ),
      ),
    )
}
