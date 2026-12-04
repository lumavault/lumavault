import type { DbOrTx } from '#/db/index.js'
import { cinemaQualitySettings } from '#/db/schemas/cinema/quality.js'

import type { QualitySettingsRow } from './types.js'

/** The preset each mode downloads at, or null before the row exists. */
export async function getQualitySettings(
  db: DbOrTx,
): Promise<QualitySettingsRow | null> {
  const [row] = await db.select().from(cinemaQualitySettings).limit(1)
  return row ?? null
}
