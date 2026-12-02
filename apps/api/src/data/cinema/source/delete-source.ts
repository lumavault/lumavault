import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import { eq } from 'drizzle-orm'

import type { SourceRow } from './types.js'

/** Deletes a source and returns it, or null when it was already gone. */
export async function deleteSource(
  db: DbOrTx,
  sourceId: string,
): Promise<SourceRow | null> {
  const [row] = await db
    .delete(cinemaSources)
    .where(eq(cinemaSources.id, uuid(sourceId)))
    .returning()
    .catch(noRowsOnBadUuid)
  return row ?? null
}
