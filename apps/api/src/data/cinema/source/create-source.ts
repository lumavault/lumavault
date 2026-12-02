import type { DbOrTx } from '#/db/index.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'

import type { NewSource, SourceRow } from './types.js'

/** Inserts an enabled source add-on. Throws a unique violation when the link is taken. */
export async function createSource(
  db: DbOrTx,
  source: NewSource,
): Promise<SourceRow> {
  const [row] = await db.insert(cinemaSources).values(source).returning()
  return row!
}
