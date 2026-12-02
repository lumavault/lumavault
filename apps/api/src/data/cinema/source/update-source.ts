import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import { eq } from 'drizzle-orm'

import type { SourceRow } from './types.js'

/** Turns a source on or off and returns it, or null when missing. */
export async function setSourceEnabled(
  db: DbOrTx,
  sourceId: string,
  enabled: boolean,
): Promise<SourceRow | null> {
  const [row] = await db
    .update(cinemaSources)
    .set({ enabled })
    .where(eq(cinemaSources.id, uuid(sourceId)))
    .returning()
    .catch(noRowsOnBadUuid)
  return row ?? null
}

/** Records when a source was last asked for streams and the error it gave, null on success. */
export async function recordSourceCheck(
  db: DbOrTx,
  sourceId: string,
  check: { checkedAt: Date; error: string | null },
): Promise<void> {
  await db
    .update(cinemaSources)
    .set({ lastCheckedAt: check.checkedAt, lastError: check.error })
    .where(eq(cinemaSources.id, uuid(sourceId)))
}
