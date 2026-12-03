import type { DbOrTx } from '#/db/index.js'
import { cinemaEvictions } from '#/db/schemas/cinema/storage.js'

import type { EvictionRow, NewEviction } from './types.js'

/** Records a file the eviction worker removed from the shared library. */
export async function createEviction(
  db: DbOrTx,
  eviction: NewEviction,
): Promise<EvictionRow> {
  const [row] = await db.insert(cinemaEvictions).values(eviction).returning()
  return row!
}
